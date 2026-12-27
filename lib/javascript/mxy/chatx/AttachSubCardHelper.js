/**
 * Sub-card identity, indexed [ATTACH] payload parser, and sibling sub-block
 * expander for multi-ATTACH Mode B capture fences in gemx (zero backticks).
 */

import { GemxConfig } from "./GemxConfig.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";

const MUTATION_CHANNELS = new Set(["FILE", "PATCH", "JSON", "TODO", "REM", "ADD"]);
const SUB_KEY_TAIL_RE = /^(.*)::(\d+)$/;
const LEGACY_HASH_TAIL_RE = /^(.*)#(\d+)$/;

/** Resolves blockId::attachIndex sub-card keys and expands multi-ATTACH fences. */
export class AttachSubCardHelper {
  static SUB_CARD_SEP = "::";

  /** Normalize a raw 0-based attachIndex integer with non-negative fallback. */
  static normalizeAttachIndex(rawIndex, fallback = 0) {
    if (Number.isInteger(rawIndex) && rawIndex >= 0) return rawIndex;
    return Number.isInteger(fallback) && fallback >= 0 ? fallback : 0;
  }

  /** Split an optional trailing ::index suffix from a block or sub-card ID. */
  static splitSubCardKey(rawId = "") {
    const clean = String(rawId || "").trim();
    const match = clean.match(SUB_KEY_TAIL_RE);
    if (!match) {
      return { baseBlockId: clean, attachIndex: 0, hasExplicitKey: false };
    }
    return {
      baseBlockId: match[1],
      attachIndex: Number(match[2]) || 0,
      hasExplicitKey: true,
    };
  }

  /** Format canonical blockId::attachIndex sub-card key without double suffixes. */
  static formatSubCardKey(blockId = "", attachIndex = undefined) {
    const split = AttachSubCardHelper.splitSubCardKey(blockId);
    const idx = AttachSubCardHelper.normalizeAttachIndex(
      attachIndex,
      split.attachIndex
    );
    const base = split.baseBlockId || "attach";
    return base + AttachSubCardHelper.SUB_CARD_SEP + String(idx);
  }

  /** Resolve canonical blockId::attachIndex key from a block object or string ID. */
  static resolveCardKey(blockOrId, attachIndex = undefined) {
    if (blockOrId && typeof blockOrId === "object") {
      if (
        attachIndex === undefined &&
        typeof blockOrId.subCardKey === "string" &&
        blockOrId.subCardKey.includes(AttachSubCardHelper.SUB_CARD_SEP)
      ) {
        return AttachSubCardHelper.formatSubCardKey(blockOrId.subCardKey);
      }
      const rawId = String(
        blockOrId.blockId || blockOrId.parentBlockId || ""
      ).trim();
      const split = AttachSubCardHelper.splitSubCardKey(rawId);
      const effIdx =
        attachIndex !== undefined
          ? attachIndex
          : Number.isInteger(blockOrId.attachIndex) && blockOrId.attachIndex >= 0
          ? blockOrId.attachIndex
          : split.attachIndex;
      return AttachSubCardHelper.formatSubCardKey(split.baseBlockId, effIdx);
    }
    return AttachSubCardHelper.formatSubCardKey(blockOrId, attachIndex);
  }

  /** Resolve the parent fence blockId stripped of sub-card ::index suffixes. */
  static resolveRootBlockId(blockOrId) {
    if (blockOrId && typeof blockOrId === "object") {
      const raw = String(
        blockOrId.parentBlockId || blockOrId.blockId || ""
      ).trim();
      return AttachSubCardHelper.splitSubCardKey(raw).baseBlockId;
    }
    return AttachSubCardHelper.splitSubCardKey(blockOrId).baseBlockId;
  }

  /** Look up a card state entry by sub-card key, block, or legacy #ordinal ID. */
  static lookupCardState(cardStates, blockOrId, attachIndex = undefined) {
    if (!(cardStates instanceof Map)) return null;
    const primaryKey = AttachSubCardHelper.resolveCardKey(blockOrId, attachIndex);
    if (cardStates.has(primaryKey)) return cardStates.get(primaryKey);
    if (typeof blockOrId === "string" && attachIndex === undefined) {
      const mHash = blockOrId.trim().match(LEGACY_HASH_TAIL_RE);
      if (mHash) {
        const ordIdx = Math.max(0, Number(mHash[2]) - 1);
        const directOrd = AttachSubCardHelper.formatSubCardKey(blockOrId, ordIdx);
        if (cardStates.has(directOrd)) return cardStates.get(directOrd);
        const parentOrd = AttachSubCardHelper.formatSubCardKey(mHash[1], ordIdx);
        if (cardStates.has(parentOrd)) return cardStates.get(parentOrd);
      }
    }
    return null;
  }

  /** Format compact companion FILE/PATCH/ledger mutation summary text. */
  static formatCompanionSummary(infoOrState = null) {
    if (!infoOrState || typeof infoOrState !== "object") return "";
    const fileCount = Math.max(0, Number(infoOrState.companionFileCount) || 0);
    const patchCount = Math.max(0, Number(infoOrState.companionPatchCount) || 0);
    const otherCount = Math.max(0, Number(infoOrState.companionOtherCount) || 0);
    const total = fileCount + patchCount + otherCount;
    if (total === 0) return "";
    const parts = [];
    if (fileCount > 0) parts.push(fileCount + " FILE");
    if (patchCount > 0) parts.push(patchCount + " PATCH");
    if (otherCount > 0) parts.push(otherCount + " ledger");
    const codeCount = fileCount + patchCount;
    if (codeCount > 0 && otherCount === 0) {
      return "+" + codeCount + " companion file(s) (" + parts.join(", ") + ")";
    }
    return "+" + total + " companion mutation(s) (" + parts.join(", ") + ")";
  }

  /** Parse indexed [ATTACH] payload and companion mutation counts for a sub-card. */
  static parseBlockAttachInfo(block) {
    const rawText = block && typeof block.rawText === "string" ? block.rawText : "";
    const meta = GemxConfig.inspectCapturePayload(rawText);
    const payloads =
      block && Array.isArray(block.attachPayloads) && block.attachPayloads.length > 0
        ? block.attachPayloads
        : meta.attachPayloads;
    const channels = block && Array.isArray(block.channels) ? block.channels : meta.channels;
    const allFilePaths = block && Array.isArray(block.filePaths) ? block.filePaths : meta.filePaths;
    const patchSet = new Set(
      (block && Array.isArray(block.patchPaths) ? block.patchPaths : meta.patchPaths) || []
    );
    const pureFileCount = (allFilePaths || []).filter((p) => !patchSet.has(p)).length;
    const patchCount = patchSet.size;
    const otherCount = (channels || []).filter(
      (ch) => ch === "JSON" || ch === "TODO" || ch === "REM" || ch === "ADD"
    ).length;
    const companionMutationCount = pureFileCount + patchCount + otherCount;
    const hasCompanionMutations =
      companionMutationCount > 0 || (channels || []).some((ch) => MUTATION_CHANNELS.has(ch));
    const countsObj = {
      companionFileCount: pureFileCount,
      companionPatchCount: patchCount,
      companionOtherCount: otherCount,
      companionMutationCount,
    };
    const companionSummary = AttachSubCardHelper.formatCompanionSummary(countsObj);
    if (!payloads || payloads.length === 0) {
      return {
        ok: false, directive: null, rawPayload: "", attachIndex: 0, directives: [],
        hasCompanionMutations, ...countsObj, companionSummary,
        error: "No [ATTACH] payload found in block.",
      };
    }
    const directives = payloads.map((raw, idx) => {
      const res = SprintArchetypeHelper.enrichParsedAttachEntry(
        raw,
        GemxConfig.parseAttachDirectiveJson(raw)
      );
      const rawStr = typeof raw === "string" ? raw : JSON.stringify(raw || {});
      const isCont = Boolean(
        res?.ok && res.directive && /"continuation(?:_handoff|Handoff)"\s*:\s*true/.test(rawStr)
      );
      return {
        index: idx, raw: rawStr, ...res,
        ...(isCont ? { directive: { ...res.directive, continuation_handoff: true } } : {}),
      };
    });
    const splitKey = AttachSubCardHelper.splitSubCardKey(
      block?.subCardKey || block?.blockId || ""
    );
    const fallbackIdx = splitKey.hasExplicitKey ? splitKey.attachIndex : 0;
    const reqIdx = AttachSubCardHelper.normalizeAttachIndex(block?.attachIndex, fallbackIdx);
    const chosenIdx = Math.max(0, Math.min(directives.length - 1, reqIdx));
    const chosen = directives[chosenIdx];
    return {
      ok: chosen.ok, directive: chosen.directive, rawPayload: chosen.raw,
      attachIndex: reqIdx, directives, hasCompanionMutations, ...countsObj,
      companionSummary, error: chosen.error,
    };
  }

  /** Expand one Mode B capture block into 1..N sibling [ATTACH] sub-card blocks. */
  static expandAttachSubBlocks(block) {
    if (!block || typeof block !== "object") return [];
    if (
      Number(block.cardTotal) > 1 &&
      Number.isInteger(block.attachIndex) &&
      typeof block.subCardKey === "string"
    ) {
      return [block];
    }
    const payloads =
      Array.isArray(block.attachPayloads) && block.attachPayloads.length > 0
        ? block.attachPayloads
        : GemxConfig.inspectCapturePayload(block.rawText || "").attachPayloads;
    const baseId =
      AttachSubCardHelper.resolveRootBlockId(block) || String(block.blockId || "");
    if (!Array.isArray(payloads) || payloads.length <= 1) {
      const idx = AttachSubCardHelper.normalizeAttachIndex(block.attachIndex, 0);
      const subCardKey = AttachSubCardHelper.formatSubCardKey(
        block.blockId || baseId,
        idx
      );
      return [
        {
          ...block,
          parentBlockId: block.parentBlockId || baseId,
          attachIndex: idx,
          subCardKey,
          domCardId: block.domCardId || String(block.blockId || subCardKey),
          rawAttachPayload: Array.isArray(payloads) && payloads.length === 1 ? payloads[0] : "",
          cardOrdinal: 1,
          cardTotal: 1,
        },
      ];
    }
    return payloads.map((raw, idx) => {
      const subCardKey = AttachSubCardHelper.formatSubCardKey(baseId, idx);
      return {
        ...block,
        blockId: baseId,
        parentBlockId: baseId,
        attachIndex: idx,
        subCardKey,
        domCardId: subCardKey,
        rawAttachPayload: raw,
        attachPayloads: payloads,
        cardOrdinal: idx + 1,
        cardTotal: payloads.length,
      };
    });
  }

  /** Summarize aggregate status badge across 1..N sibling [ATTACH] card states. */
  static summarizeAttachStates(attachStates = []) {
    const list = Array.isArray(attachStates) ? attachStates.filter(Boolean) : [];
    if (list.length === 0) return { badgeText: "", badgeTone: "info" };
    if (list.length === 1) {
      return {
        badgeText: list[0].badgeText || "",
        badgeTone: list[0].badgeTone || "info",
      };
    }
    const err = list.find((s) => s.badgeTone === "err" && s.badgeText);
    if (err) return { badgeText: err.badgeText, badgeTone: "err" };
    const done = list.filter((s) => s.status === "SENT" || s.status === "STAGED").length;
    if (done > 0) {
      const tone = list.some((s) => s.badgeTone === "warn") ? "warn" : "ok";
      return {
        badgeText: "✅ " + done + "/" + list.length + " [ATTACH] cards staged/launched",
        badgeTone: tone,
      };
    }
    const warn = list.find((s) => s.badgeTone === "warn" && s.badgeText);
    if (warn) return { badgeText: warn.badgeText, badgeTone: "warn" };
    return {
      badgeText: list[0].badgeText || "",
      badgeTone: list[0].badgeTone || "info",
    };
  }

  /** Canonical label for the per-ATTACH explicit Right-Docked Window button. */
  static RIGHT_WINDOW_LABEL = "Open Right Window";

  /** Resolve explicit right-docked window spawn options from WindowBoundsController. */
  static async resolveRightWindowOptions(windowBoundsCtrl = null, overrides = {}) {
    const ov = overrides && typeof overrides === "object" ? overrides : {};
    if (windowBoundsCtrl && typeof windowBoundsCtrl.resolveRightWindowPayload === "function") {
      return await windowBoundsCtrl.resolveRightWindowPayload(ov);
    }
    if (windowBoundsCtrl && typeof windowBoundsCtrl.resolveSpawnPayload === "function") {
      return await windowBoundsCtrl.resolveSpawnPayload({
        ...ov,
        target: "window",
        spawnMode: "right_docked_window",
      });
    }
    const rawBounds = ov.windowBounds && typeof ov.windowBounds === "object" ? { ...ov.windowBounds } : null;
    return {
      target: "window",
      spawnMode: "right_docked_window",
      ...(rawBounds ? { windowBounds: rawBounds } : {}),
    };
  }

  /** Normalize effective ATTACH relay target, spawnMode, and saved windowBounds. */
  static normalizeRelayTarget(state = null, opts = {}) {
    const ov = opts && typeof opts === "object" ? opts : {};
    const rawOptTarget = String(ov.target || "").trim().toLowerCase();
    const rawOptMode = String(ov.spawnMode || "").trim().toLowerCase();
    const wantWindow = Boolean(
      ov.openRightWindow === true ||
        rawOptTarget === "window" ||
        rawOptMode === "right_docked_window"
    );
    const bounds =
      ov.windowBounds && typeof ov.windowBounds === "object" ? { ...ov.windowBounds } : null;
    if (wantWindow) {
      return {
        effectiveTarget: "window",
        isNewWindowOrTab: true,
        spawnMode: "right_docked_window",
        windowBounds: bounds,
      };
    }
    const baseTarget = String(
      rawOptTarget || state?.draftTarget || state?.directive?.target || "new"
    )
      .trim()
      .toLowerCase();
    const isCurrent = baseTarget === "current";
    return {
      effectiveTarget: isCurrent ? "current" : "new",
      isNewWindowOrTab: !isCurrent,
      spawnMode: rawOptMode || (isCurrent ? "" : "same_window_tab"),
      windowBounds: bounds,
    };
  }

  /** Snapshot right-window spawn options onto ATTACH card state. */
  static captureSpawnMemory(state = null, opts = {}, targetSpec = null) {
    const ov = opts && typeof opts === "object" ? opts : {};
    const spec = targetSpec || AttachSubCardHelper.normalizeRelayTarget(state, ov);
    const isRightWin = Boolean(
      ov.openRightWindow === true ||
        spec.effectiveTarget === "window" ||
        spec.spawnMode === "right_docked_window"
    );
    const lastSpawnMode = isRightWin
      ? "right_docked_window"
      : String(ov.spawnMode || spec.spawnMode || "");
    const rawBounds =
      (ov.windowBounds && typeof ov.windowBounds === "object" && ov.windowBounds) ||
      (spec.windowBounds && typeof spec.windowBounds === "object" && spec.windowBounds) ||
      null;
    const mem = {
      lastOpenRightWindow: isRightWin,
      lastSpawnMode,
      lastWindowBounds: rawBounds ? { ...rawBounds } : null,
    };
    if (state && typeof state === "object") Object.assign(state, mem);
    return mem;
  }

  /** Build merged human-override retry options preserving right-window memory. */
  static buildHumanOverrideOptions(state = null, extraOpts = {}) {
    const ex = extraOpts && typeof extraOpts === "object" ? extraOpts : {};
    const hasExplicitTarget = Boolean(
      ex.target || ex.spawnMode || ex.openRightWindow !== undefined
    );
    const wantWin = Boolean(
      ex.openRightWindow === true ||
        String(ex.target || "").trim().toLowerCase() === "window" ||
        String(ex.spawnMode || "").trim().toLowerCase() === "right_docked_window" ||
        (!hasExplicitTarget && state?.lastOpenRightWindow === true)
    );
    const savedMode = String(
      ex.spawnMode || (wantWin ? "right_docked_window" : state?.lastSpawnMode || "")
    ).trim();
    const rawBounds =
      (ex.windowBounds && typeof ex.windowBounds === "object" && ex.windowBounds) ||
      (wantWin && state?.lastWindowBounds && typeof state.lastWindowBounds === "object"
        ? state.lastWindowBounds
        : null);
    return {
      ...ex,
      ...(wantWin
        ? { target: "window", openRightWindow: true, spawnMode: "right_docked_window" }
        : savedMode
        ? { spawnMode: savedMode }
        : {}),
      ...(rawBounds ? { windowBounds: { ...rawBounds } } : {}),
      autoAttach: false,
      autonomous: false,
      yolo: false,
      humanOverride: true,
    };
  }

  /** Resolve queueAcrossBurstWindow and bounded burst-retry behavior for ATTACH relays. */
  static resolveAttachBurstBehavior({
    isNewSpawn = false,
    isAuto = false,
    humanOverride = false,
    relayRes = null,
    antiBurstMs = null,
    defaultBurstMs = 8000,
  } = {}) {
    const autoFlag = Boolean(isAuto);
    const queueAcrossBurstWindow = Boolean(isNewSpawn && autoFlag);
    const hasExplicitCap =
      antiBurstMs !== null &&
      antiBurstMs !== undefined &&
      Number.isFinite(Number(antiBurstMs));
    const burstCapMs = hasExplicitCap
      ? Math.max(0, Number(antiBurstMs))
      : Math.max(0, Number(defaultBurstMs) || 8000);
    const cooldownMs = Math.max(0, Number(relayRes?.cooldownMs) || 0);
    const isRetryableStatus = Boolean(
      relayRes &&
        !relayRes.ok &&
        (relayRes.statusCode === "SPAWN_ALREADY_IN_FLIGHT" ||
          (relayRes.statusCode === "TAB_SPAWN_RATE_LIMITED" &&
            cooldownMs > 0 &&
            cooldownMs <= burstCapMs))
    );
    const shouldRetryBurst = Boolean(autoFlag && isNewSpawn && !humanOverride && isRetryableStatus);
    const retryDelayMs = shouldRetryBurst ? Math.max(50, cooldownMs || 250) : 0;
    return {
      queueAcrossBurstWindow,
      burstCapMs,
      shouldRetryBurst,
      retryDelayMs,
    };
  }

  /** Build the per-ATTACH Open Right Window action button element. */
  static createRightWindowButton(doc, block, state, onClick, opts = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const domId = String(block?.domCardId || block?.blockId || "");
    const btn = Object.assign(doc.createElement("button"), {
      type: "button",
      disabled: Boolean(state?.busy || !state?.valid),
      textContent: String(opts?.label || AttachSubCardHelper.RIGHT_WINDOW_LABEL),
      title: "Open [ATTACH] handoff in a right-docked window using saved WindowBoundsController bounds",
    });
    btn.setAttribute("data-attach-right-window", domId);
    btn.style.cssText =
      "border:1px solid #0284c7;background:#0f172a;color:#bae6fd;border-radius:5px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer;";
    if (typeof onClick === "function") {
      btn.addEventListener("click", () => onClick(block));
    }
    return btn;
  }

  /** Lint start_sprint_discovery files for raw code paths and full code bundles. */
  static _lintMvipDiscoveryFiles(directive = {}) {
    const dir = directive && typeof directive === "object" ? directive : {};
    if (!dir.start_sprint_discovery && !dir.startSprintDiscovery) return [];
    const files = Array.isArray(dir.files) ? dir.files : [];
    const badBundles = [], badCode = [];
    for (const rawItem of files) {
      const tok = String(rawItem || "").trim().replace(/^(?:\.\/)+/, "");
      if (!tok) continue;
      if (/^@bundle(?:_all)?(?::|$)/i.test(tok)) {
        badBundles.push(tok);
      } else if (/(?:^|\/)(?:lib|ext|bin|tests)\//i.test(tok) || /\.(?:py|js|mjs|cjs|ts|tsx|jsx)$/i.test(tok)) {
        badCode.push(tok);
      }
    }
    const warnings = [];
    if (badBundles.length > 0) {
      warnings.push("start_sprint_discovery [ATTACH] should pack MVIP routers only, not full code bundles (" + badBundles.join(", ") + ").");
    }
    if (badCode.length > 0) {
      const shown = badCode.slice(0, 4).join(", ") + (badCode.length > 4 ? ", +" + (badCode.length - 4) + " more" : "");
      warnings.push("start_sprint_discovery [ATTACH] should pack MVIP routers only, not raw code files (" + shown + ").");
    }
    return warnings;
  }

  /** Canonical label for the opt-in Turn-1 Warm-up handshake checkbox. */
  static WARM_UP_LABEL = "Warm-up";

  /** Zero-attachment /neon low prompt used to mint a fresh chat before seeding. */
  static WARM_UP_PROMPT = "/neon low\nAcknowledge with OK to initialize this chat session.";

  /** Thinking gear for opt-in Turn-1 chat-mint Warm-up handshakes. */
  static WARM_UP_GEAR = "LOW";

  /** Model label for opt-in Turn-1 chat-mint Warm-up handshakes. */
  static WARM_UP_MODEL = "4 Neon";

  /** Build the unchecked-by-default Warm-up checkbox label beside Auto-send. */
  static _createWarmUpCheckbox(doc, block, state, onChange, opts = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const domId = String(block?.domCardId || block?.blockId || "");
    const wrap = doc.createElement("label");
    wrap.setAttribute("data-attach-warmup-wrap", domId);
    wrap.title =
      "Opt-in 0-attachment /neon low Turn-1 chat-mint handshake before staging seed pack";
    wrap.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#cbd5e1;cursor:pointer;user-select:none;";
    const input = Object.assign(doc.createElement("input"), {
      type: "checkbox",
      checked: Boolean(state?.draftWarmUp === true),
      disabled: Boolean(state?.busy || !state?.valid),
    });
    input.setAttribute("data-attach-warmup", domId);
    input.addEventListener("change", () => {
      const next = Boolean(input.checked);
      if (state && typeof state === "object") state.draftWarmUp = next;
      if (typeof onChange === "function") onChange(block, next);
    });
    const span = Object.assign(doc.createElement("span"), {
      textContent: String(opts?.label || AttachSubCardHelper.WARM_UP_LABEL),
    });
    wrap.appendChild?.(input);
    wrap.appendChild?.(span);
    wrap.checkbox = input;
    wrap.labelSpan = span;
    const autoSendEl = opts?.autoSendEl || null;
    if (autoSendEl?.parentNode && typeof autoSendEl.parentNode.insertBefore === "function") {
      autoSendEl.parentNode.insertBefore(wrap, autoSendEl.nextSibling || null);
    }
    return wrap;
  }

  /** Set inline Warm-up checkbox boolean on an ATTACH card state. */
  static _setDraftWarmUp(cardStates, blockOrKey, warmUp) {
    const st = AttachSubCardHelper.lookupCardState(cardStates, blockOrKey);
    if (st) st.draftWarmUp = Boolean(warmUp);
    return st || null;
  }

  /** Resolve whether an ATTACH launch opted into Turn-1 Warm-up handshake. */
  static _shouldRunWarmUp(state = null, opts = {}, isNewSpawn = true) {
    if (!isNewSpawn) return false;
    if (opts?.warmUp === false || opts?.warm_up === false) return false;
    return Boolean(
      opts?.warmUp === true ||
        opts?.warm_up === true ||
        state?.draftWarmUp === true ||
        state?.directive?.warm_up === true ||
        state?.directive?.warmUp === true
    );
  }

  /** Build the 0-attachment /neon low Turn-1 chat-mint handshake relay payload. */
  static _buildWarmUpRelayPayload(baseMsg = {}) {
    const msg = baseMsg && typeof baseMsg === "object" ? baseMsg : {};
    return {
      type: msg.type || GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
      target: msg.target || "new",
      ...(msg.spawnMode ? { spawnMode: msg.spawnMode } : {}),
      ...(msg.windowBounds ? { windowBounds: msg.windowBounds } : {}),
      ...(msg.cleanSlate ? { cleanSlate: true } : {}),
      ...(msg.exclusiveClaim ? { exclusiveClaim: true } : {}),
      ...(msg.queueAcrossBurstWindow ? { queueAcrossBurstWindow: true } : {}),
      ...(msg.claimId ? { claimId: msg.claimId } : {}),
      ...(msg.autoAttach ? { autoAttach: true } : {}),
      ...(msg.humanOverride ? { humanOverride: true } : {}),
      ...(msg.autoArmKvGuard ? { autoArmKvGuard: true } : {}),
      warmUpHandshake: true,
      model: AttachSubCardHelper.WARM_UP_MODEL,
      gear: AttachSubCardHelper.WARM_UP_GEAR,
      shouldSend: true,
      fileSpecs: [],
      packName: "",
      prompt: AttachSubCardHelper.WARM_UP_PROMPT,
      chainCount: Number(msg.chainCount) || 0,
    };
  }

  /** Build follow-up current-tab seed-pack relay payload after Warm-up mint. */
  static _buildPostWarmUpSeedPayload(baseMsg = {}, warmUpRes = null) {
    const msg = baseMsg && typeof baseMsg === "object" ? baseMsg : {};
    const mintedTabId = Number(
      warmUpRes?.tabId ?? warmUpRes?.targetTabId ?? warmUpRes?.tab?.id
    );
    const next = { ...msg, target: "current", cleanSlate: false, warmUpCompleted: true };
    delete next.spawnMode;
    delete next.windowBounds;
    delete next.exclusiveClaim;
    delete next.queueAcrossBurstWindow;
    if (Number.isInteger(mintedTabId) && mintedTabId > 0) next.tabId = mintedTabId;
    return next;
  }

  /** Dispatch ATTACH relay with optional 0-attachment /neon low Warm-up. */
  static async _dispatchRelayWithWarmUp(params = {}) {
    const {
      runtimeMessenger, relayMsg, state, opts = {}, isNewSpawn = false,
      isAuto = false, humanOverride = false, antiBurstMs = null,
      defaultBurstMs = 8000, sleepFn = null,
    } = params;
    const sendWithBurstRetry = async (msgObj) => {
      let res = await runtimeMessenger(msgObj);
      const burst = AttachSubCardHelper.resolveAttachBurstBehavior({
        isNewSpawn, isAuto, humanOverride, relayRes: res, antiBurstMs, defaultBurstMs,
      });
      if (burst.shouldRetryBurst && typeof sleepFn === "function") {
        await sleepFn(burst.retryDelayMs);
        res = await runtimeMessenger(msgObj);
      }
      return res;
    };
    if (!AttachSubCardHelper._shouldRunWarmUp(state, opts, isNewSpawn)) {
      return await sendWithBurstRetry(relayMsg);
    }
    if (state) state.badgeText = "Running /neon low Turn-1 Warm-up handshake…";
    const warmRes = await sendWithBurstRetry(
      AttachSubCardHelper._buildWarmUpRelayPayload(relayMsg)
    );
    if (!warmRes || !warmRes.ok) return warmRes;
    if (state) state.badgeText = "Warm-up minted chat — staging seed pack…";
    const seedRes = await runtimeMessenger(
      AttachSubCardHelper._buildPostWarmUpSeedPayload(relayMsg, warmRes)
    );
    if (!seedRes || typeof seedRes !== "object") return seedRes;
    const tabId = seedRes.tabId ?? warmRes.tabId ?? warmRes.targetTabId ?? warmRes.tab?.id;
    return { ...seedRes, ...(tabId ? { tabId } : {}), warmUpPerformed: true };
  }
}
