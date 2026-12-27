import { AttachmentMimeNormalizer } from "./AttachmentMimeNormalizer.js";
import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";

/** Normalizes clean-slate, chip-wipe, burst, and claim staging options. */

function _pickBool(primary, secondary) {
  if (primary !== undefined) return Boolean(primary);
  if (secondary !== undefined) return Boolean(secondary);
  return undefined;
}

function _hasSprintHandoffOrSeedSignal(msg = {}, flow = "stage") {
  return Boolean(
    flow === "handoff" ||
      msg?.startSprintDiscovery ||
      msg?.start_sprint_discovery ||
      msg?.seedSprintState ||
      msg?.seed_sprint_state ||
      msg?.seedDiscoveryState ||
      msg?.seed_discovery_state ||
      msg?.isPreSeededSprint ||
      msg?.is_preseeded_sprint
  );
}

/** Normalizes stage, attach, and sprint handoff payloads for MV3 background. */
export class StagePayloadNormalizer {
  /** Return true when flow or message targets a newly spawned Gemini tab. */
  static isNewTabTarget(msg = {}, opts = {}) {
    const flow = String(opts?.flow || "stage").trim().toLowerCase();
    if (flow === "handoff") return true;
    if (opts?.target !== undefined) {
      return String(opts.target || "").trim().toLowerCase() === "new";
    }
    if (msg?.target !== undefined) {
      return String(msg.target || "").trim().toLowerCase() === "new";
    }
    return flow === "attach";
  }

  /** Return true when message represents an automated sprint or handoff turn. */
  static isAutomatedSprintTurn(msg = {}, opts = {}) {
    const flow = String(opts?.flow || "stage").trim().toLowerCase();
    if (_hasSprintHandoffOrSeedSignal(msg, flow)) return true;
    const isRelay = Boolean(
      opts?.isComposerRelay ?? msg?.isComposerRelay ?? msg?.is_composer_relay
    );
    if (isRelay) return false;
    return Boolean(opts?.isSprintTurn || msg?.isSprintTurn || msg?.is_sprint_turn);
  }

  /** Extract explicit burst-queue and exclusive-claim options from message. */
  static extractBurstClaimOpts(msg = {}) {
    const src = msg && typeof msg === "object" ? msg : {};
    const burst = _pickBool(src.queueAcrossBurstWindow, src.queue_across_burst_window);
    const exclusive = _pickBool(src.exclusiveClaim, src.exclusive_claim);
    const claimId = String(src.claimId ?? src.claim_id ?? "").trim();
    return {
      ...(burst !== undefined ? { queueAcrossBurstWindow: burst } : {}),
      ...(exclusive !== undefined ? { exclusiveClaim: exclusive } : {}),
      ...(claimId ? { claimId } : {}),
    };
  }

  /** Normalize clean-slate, chip-wipe, draft, burst, claim, and spawn flags. */
  static normalize(msg = {}, opts = {}) {
    const src = msg && typeof msg === "object" ? msg : {};
    const flow = String(opts?.flow || "stage").trim().toLowerCase() || "stage";
    const isNewTab = StagePayloadNormalizer.isNewTabTarget(src, { ...opts, flow });
    const target = isNewTab ? "new" : "current";
    const hasSeedOrHandoff = _hasSprintHandoffOrSeedSignal(src, flow);
    const isCorpusWave = Boolean(
      src.isPreSeededSprint ||
        src.is_preseeded_sprint ||
        src.seedSprintState?.plan?.kind === "corpus" ||
        src.seed_sprint_state?.plan?.kind === "corpus" ||
        src.seedSprintState?.manifest?.kind === "corpus"
    );
    const rawRelay = Boolean(
      opts?.isComposerRelay ?? src.isComposerRelay ?? src.is_composer_relay
    );
    const isAutomatedSprint = StagePayloadNormalizer.isAutomatedSprintTurn(src, {
      ...opts,
      flow,
      isComposerRelay: rawRelay,
    });
    const isComposerRelay = Boolean(rawRelay && !hasSeedOrHandoff);
    const appendBeforeSend = Boolean(src.appendBeforeSend ?? src.append_before_send);
    const clearWhenEmpty = Boolean(src.clearWhenEmpty ?? src.clear_when_empty);
    const explicitClean = _pickBool(src.cleanSlate, src.clean_slate);
    const cleanSlate =
      explicitClean !== undefined
        ? explicitClean
        : Boolean(
            isNewTab ||
              hasSeedOrHandoff ||
              opts?.isColdTab ||
              src.isColdTab ||
              src.is_cold_tab
          );
    const explicitClearChips = _pickBool(src.clearExistingChips, src.clear_existing_chips);
    const clearExistingChips =
      cleanSlate ||
      (explicitClearChips !== undefined
        ? explicitClearChips
        : Boolean(isNewTab || isAutomatedSprint));
    const explicitReplace = _pickBool(src.replaceDraft, src.replace_draft);
    const replaceDraft =
      cleanSlate ||
      (explicitReplace !== undefined
        ? explicitReplace
        : Boolean((isNewTab || isAutomatedSprint) && !appendBeforeSend));
    const queueAcrossBurstWindow = Boolean(
      _pickBool(src.queueAcrossBurstWindow, src.queue_across_burst_window)
    );
    const exclusiveClaim = Boolean(_pickBool(src.exclusiveClaim, src.exclusive_claim));
    const claimId = String(src.claimId ?? src.claim_id ?? "").trim();
    const expectedExistingPrompt = String(
      src.expectedExistingPrompt ?? src.expected_existing_prompt ?? ""
    );
    const pinSameWindow = Boolean(flow === "handoff" || isCorpusWave);
    const spawnMode = pinSameWindow
      ? "same_window_tab"
      : String(opts?.spawnMode ?? src.spawnMode ?? src.spawn_mode ?? "").trim();
    return {
      flow,
      target,
      isAutomatedSprintTurn: isAutomatedSprint,
      isComposerRelay,
      cleanSlate,
      clearExistingChips,
      replaceDraft,
      queueAcrossBurstWindow,
      exclusiveClaim,
      claimId,
      expectedExistingPrompt,
      appendBeforeSend,
      clearWhenEmpty,
      ...(spawnMode ? { spawnMode } : {}),
    };
  }

  /** Build optional stage flag overrides for inline tab-staging messages. */
  static buildInlineStageFlags(msg = {}, opts = {}) {
    const norm = StagePayloadNormalizer.normalize(msg, opts);
    return {
      ...(norm.cleanSlate ? { cleanSlate: true } : {}),
      ...(norm.clearExistingChips ? { clearExistingChips: true } : {}),
      ...(norm.replaceDraft ? { replaceDraft: true } : {}),
      ...(norm.clearWhenEmpty ? { clearWhenEmpty: true } : {}),
      ...(norm.appendBeforeSend ? { appendBeforeSend: true } : {}),
      ...(norm.expectedExistingPrompt
        ? { expectedExistingPrompt: norm.expectedExistingPrompt }
        : {}),
      ...(norm.queueAcrossBurstWindow ? { queueAcrossBurstWindow: true } : {}),
      ...(norm.exclusiveClaim ? { exclusiveClaim: true } : {}),
      ...(norm.claimId ? { claimId: norm.claimId } : {}),
    };
  }

  /** Build normalized MAIN-world stage payload across stage/attach/handoff. */
  static buildStagePayload(msg = {}, opts = {}) {
    const norm = StagePayloadNormalizer.normalize(msg, opts);
    const rawSpecs = Array.isArray(opts?.fileSpecs)
      ? opts.fileSpecs
      : Array.isArray(msg?.fileSpecs)
      ? msg.fileSpecs
      : [];
    const preparedSpecs =
      opts?.preserveHydratedBinary === true
        ? rawSpecs
        : BinaryMediaSpecHydrator.sanitizeSpecsForIpc(rawSpecs);
    const fileSpecs = AttachmentMimeNormalizer.normalizeFileSpecs(preparedSpecs);
    const hasStreamingBin = fileSpecs.some(
      (sp) =>
        BinaryMediaSpecHydrator.isStreamingBinarySpec(sp) &&
        !(opts?.preserveHydratedBinary === true && sp?.encoding === "base64" && sp?.content)
    );
    const explicitBridge = String(
      opts?.bridgeBaseUrl ?? msg?.bridgeBaseUrl ?? msg?.bridge_base_url ?? ""
    ).trim();
    const bridgeBaseUrl = explicitBridge || (hasStreamingBin ? GemxConfig.BRIDGE.DEFAULT_URL : "");
    const prompt = String(opts?.prompt !== undefined ? opts.prompt : msg?.prompt ?? "");
    const shouldSend = Boolean(opts?.shouldSend ?? false);
    const intentToSend =
      opts?.intentToSend !== undefined ? Boolean(opts.intentToSend) : Boolean(msg?.shouldSend);
    return {
      fileSpecs,
      prompt,
      shouldSend,
      ...(bridgeBaseUrl ? { bridgeBaseUrl } : {}),
      ...(norm.isComposerRelay ? { isComposerRelay: true, intentToSend } : {}),
      ...StagePayloadNormalizer.buildInlineStageFlags(msg, opts),
    };
  }
}
