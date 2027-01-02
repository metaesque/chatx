/**
 * Opt-in Turn-1 '/neon low' READY warm-up handshake helper for Autonomous
 * Handoff cards, background.js launches, and SprintController WARMING_TAB.
 */

import { GemxConfig } from "./GemxConfig.js";

const KV_PAD_TAIL_RE =
  /(?:^|\n)([ \t]*\[WMC-KV-PAD\s+v1\b[^\r\n]*\][ \t]*(?:\n[ \t]*\[WMC-KV\s+t=\d+\s+pin=[0-9a-fA-F]{4,16}[^\r\n]*\][ \t]*)?)[ \t]*$/i;
const CHAT_ID_PATH_RE = /^(?:\/u\/\d+)?\/app\/([A-Za-z0-9_-]{3,})(?:\/|$)/i;

/** Coordinates opt-in Turn-1 warm-up checkbox UI, launch plans, and WARMING_TAB promotion. */
export class WarmupHandshakeHelper {
  static STATUS_WARMING_TAB = "WARMING_TAB";
  static WARMUP_LABEL = "Warm-up";
  static WARMUP_MODEL = "4 Neon";
  static WARMUP_GEAR = "LOW";
  static WARMUP_READY_BODY = "Reply ONLY with READY and zero other text.";
  static WARMUP_PROMPT = "/neon low\nReply ONLY with READY and zero other text.";
  static DEFAULT_CHAT_ID_WAIT_MS = 6000;
  static DEFAULT_CHAT_ID_POLL_MS = 250;

  /** Resolve opt-in warmupTurn1 boolean (default false; always false when not new-chat). */
  static resolveWarmupFlag(source = null, opts = {}, isNewSpawn = undefined) {
    const src = source && typeof source === "object" ? source : {};
    const ov = opts && typeof opts === "object" ? opts : {};
    const rawTarget = String(
      ov.target || src.draftTarget || src.target || src.directive?.target || "new"
    )
      .trim()
      .toLowerCase();
    const effectiveNew =
      isNewSpawn !== undefined ? Boolean(isNewSpawn) : rawTarget !== "current";
    if (!effectiveNew || rawTarget === "current") return false;
    const explicitOpt =
      ov.warmupTurn1 ?? ov.warmup_turn1 ?? ov.warmUp ?? ov.warm_up;
    if (explicitOpt !== undefined && explicitOpt !== null) {
      return explicitOpt === true;
    }
    if (src.draftWarmUp !== undefined && src.draftWarmUp !== null) {
      return src.draftWarmUp === true;
    }
    const dir = src.directive && typeof src.directive === "object" ? src.directive : src;
    const rawDir =
      dir.warmup_turn1 ?? dir.warmupTurn1 ?? dir.warm_up ?? dir.warmUp;
    return rawDir === true;
  }

  /** Render an unchecked-by-default Warm-up checkbox (data-attach-warmup) beside Auto-send. */
  static mountWarmupCheckbox(doc, block, state, onChange = null, opts = {}) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const domId = String(block?.domCardId || block?.blockId || "");
    const wrap = doc.createElement("label");
    wrap.setAttribute("data-attach-warmup-wrap", domId);
    wrap.title =
      "Optional 0-attachment /neon low Turn-1 READY handshake before staging files on Turn 2";
    wrap.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#cbd5e1;cursor:pointer;user-select:none;";
    const input = Object.assign(doc.createElement("input"), {
      type: "checkbox",
      checked: Boolean(state?.draftWarmUp === true),
      disabled: Boolean(state?.busy || state?.valid === false),
    });
    input.setAttribute("data-attach-warmup", domId);
    input.addEventListener("change", () => {
      const next = Boolean(input.checked);
      if (state && typeof state === "object") state.draftWarmUp = next;
      if (typeof onChange === "function") onChange(block, next);
    });
    const span = Object.assign(doc.createElement("span"), {
      textContent: String(opts?.label || WarmupHandshakeHelper.WARMUP_LABEL),
    });
    wrap.appendChild?.(input);
    wrap.appendChild?.(span);
    wrap.checkbox = input;
    wrap.labelSpan = span;
    const autoSendEl = opts?.autoSendEl || null;
    if (
      autoSendEl?.parentNode &&
      typeof autoSendEl.parentNode.insertBefore === "function"
    ) {
      autoSendEl.parentNode.insertBefore(wrap, autoSendEl.nextSibling || null);
    }
    return wrap;
  }

  /** Extract any trailing Turn-1 WMC-KV-PAD (and optional WMC-KV t=1) lines from promptText. */
  static extractKvPadTrailer(promptText = "") {
    const raw = String(promptText || "").replace(/\r\n?/g, "\n").trimEnd();
    const m = raw.match(KV_PAD_TAIL_RE);
    return m ? String(m[1] || "").trim() : "";
  }

  /** Strip a trailing Turn-1 WMC-KV-PAD trailer so Turn 2 stamps its own Turn-2 challenge. */
  static stripKvPadTrailer(promptText = "") {
    const raw = String(promptText || "").replace(/\r\n?/g, "\n");
    return raw.replace(KV_PAD_TAIL_RE, "").trimEnd();
  }

  /** Build zero-attachment '/neon low' Turn-1 READY prompt preserving Turn-1 WMC-KV-PAD. */
  static buildWarmupTurn1Prompt(opts = {}) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    const base = WarmupHandshakeHelper.WARMUP_PROMPT;
    const explicitPad = String(cfg.kvPadLine || "").trim();
    const extractedPad = explicitPad
      ? explicitPad
      : WarmupHandshakeHelper.extractKvPadTrailer(cfg.sourcePrompt || "");
    if (extractedPad) return base + "\n\n" + extractedPad;
    const guard = cfg.compactionGuard || null;
    if (
      guard &&
      typeof guard.stampOutboundText === "function" &&
      (cfg.kvGuardActive === true || guard.isKvGuardEnabled?.() === true)
    ) {
      return String(guard.stampOutboundText(base, { turnIndex: 1 }) || base);
    }
    const ledger = cfg.ledger || null;
    if (
      ledger &&
      typeof ledger.stampOutboundPrompt === "function" &&
      cfg.kvGuardActive === true
    ) {
      return String(ledger.stampOutboundPrompt(base, 1) || base);
    }
    return base;
  }

  /** Build a 0-attachment Turn-1 launch plus WARMING_TAB seed carrying deferred Turn-2 payload. */
  static buildWarmupLaunchPlan(msg = {}, opts = {}) {
    const src = msg && typeof msg === "object" ? msg : {};
    const isNew = String(src.target || "new").trim().toLowerCase() !== "current";
    const enabled = WarmupHandshakeHelper.resolveWarmupFlag(src, opts, isNew);
    if (!enabled) {
      return { shouldWarmup: false, turn1Msg: src, deferredPayload: null, seedSprintState: null };
    }
    const rawPrompt = String(src.prompt || "");
    const turn1Prompt = WarmupHandshakeHelper.buildWarmupTurn1Prompt({
      sourcePrompt: rawPrompt,
      kvPadLine: opts.kvPadLine || src.kvPadLine || "",
      kvGuardActive: Boolean(opts.kvGuardActive || src.autoArmKvGuard),
      compactionGuard: opts.compactionGuard || null,
      ledger: opts.ledger || null,
    });
    const turn2Prompt = WarmupHandshakeHelper.stripKvPadTrailer(rawPrompt);
    const seedDisc =
      src.seedDiscoveryState && typeof src.seedDiscoveryState === "object"
        ? { ...src.seedDiscoveryState }
        : null;
    const rawFiles = Array.isArray(src.fileSpecs) ? src.fileSpecs.slice() : [];
    const deferredPayload = {
      prompt: turn2Prompt,
      fileSpecs: rawFiles,
      packName: String(src.packName || ""),
      gear: String(src.gear || seedDisc?.gear || "MED"),
      model: String(src.model || seedDisc?.model || ""),
      tier: String(src.tier || seedDisc?.tier || ""),
      shouldSend: src.shouldSend !== false,
      chainCount: Number(src.chainCount) || 0,
      startSprintDiscovery: Boolean(src.startSprintDiscovery || src.start_sprint_discovery || seedDisc),
      seedDiscoveryState: seedDisc,
      autoArmKvGuard: Boolean(src.autoArmKvGuard),
    };
    const rawMaxDisc = Number(
      seedDisc?.seedManifest?.max_discovery_turns ??
        seedDisc?.maxDiscoveryTurns ??
        GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS
    );
    const maxDiscoveryTurns = Number.isFinite(rawMaxDisc) ? Math.max(0, Math.floor(rawMaxDisc)) : 1;
    const seedSprintState = {
      ...(seedDisc || {}),
      status: WarmupHandshakeHelper.STATUS_WARMING_TAB,
      warmupPending: deferredPayload,
      discoveryTurnCount: 0,
      maxDiscoveryTurns,
      sent: true,
    };
    const turn1Msg = {
      ...src,
      warmupTurn1: true,
      warmUpHandshake: true,
      model: WarmupHandshakeHelper.WARMUP_MODEL,
      gear: WarmupHandshakeHelper.WARMUP_GEAR,
      allowFamilySwitch: true,
      shouldSend: true,
      fileSpecs: [],
      packName: "",
      prompt: turn1Prompt,
      seedDiscoveryState: seedSprintState,
    };
    return { shouldWarmup: true, turn1Msg, deferredPayload, seedSprintState };
  }

  /** Return true when urlOrPath has promoted from root /app to a mounted /app/<chat_id> URL. */
  static isChatIdMounted(urlOrPath = "") {
    const raw = String(urlOrPath || "").trim();
    if (!raw) return false;
    let pathname = raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        pathname = new URL(raw).pathname || "";
      } catch (_) {
        pathname = raw.replace(/^https?:\/\/[^/]+/i, "");
      }
    }
    pathname = pathname.split(/[?#]/)[0];
    return CHAT_ID_PATH_RE.test(pathname);
  }

  /** Initialize SprintController into WARMING_TAB without decrementing maxDiscoveryTurns. */
  static initWarmingTabState(ctrl, seedPayload = {}, opts = {}) {
    if (!ctrl || !ctrl.state) return { ok: false, error: "SprintController unavailable." };
    const payload = seedPayload && typeof seedPayload === "object" ? seedPayload : {};
    const pending =
      payload.warmupPending && typeof payload.warmupPending === "object"
        ? { ...payload.warmupPending }
        : null;
    if (!pending) return { ok: false, error: "Missing warmupPending payload." };
    const seedDisc =
      pending.seedDiscoveryState && typeof pending.seedDiscoveryState === "object"
        ? pending.seedDiscoveryState
        : payload.seedManifest
        ? payload
        : null;
    const seedManifest = seedDisc?.seedManifest || payload.seedManifest || null;
    const isDiscovery = Boolean(pending.startSprintDiscovery || seedManifest);
    const rawMax = Number(
      seedManifest?.max_discovery_turns ??
        payload.maxDiscoveryTurns ??
        GemxConfig.SPRINT.DEFAULT_MAX_DISCOVERY_TURNS
    );
    const maxDiscoveryTurns = Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : 1;
    const autonomyMode =
      String(seedDisc?.autonomyMode || seedManifest?.autonomy_mode || "yolo").toLowerCase() === "manual"
        ? "manual"
        : "yolo";
    const baselineModel =
      pending.baselineModel ||
      seedDisc?.baselineModel ||
      (!isDiscovery ? pending.model || seedDisc?.model : null) ||
      ctrl.state.baselineModel ||
      (isDiscovery ? "4 Neon" : null);
    Object.assign(ctrl.state, {
      status: WarmupHandshakeHelper.STATUS_WARMING_TAB,
      statusDetail: "Warming tab (/neon low Turn-1 READY)...",
      lastError: null,
      warmupPending: pending,
      seedManifest,
      seedFileSpecs: Array.isArray(pending.fileSpecs) ? pending.fileSpecs.slice() : [],
      authoritativeSprintId: seedDisc?.authoritativeSprintId || payload.authoritativeSprintId || null,
      autonomyMode,
      activeModel: WarmupHandshakeHelper.WARMUP_MODEL,
      baselineModel,
      discoveryTurnCount: 0,
      maxDiscoveryTurns,
      updatedAt: Date.now(),
    });
    if (typeof ctrl._persistState === "function") ctrl._persistState();
    if (typeof ctrl._syncHeartbeatRegistration === "function") ctrl._syncHeartbeatRegistration();
    ctrl.onStateChange?.(ctrl.state);
    const initialStep = {
      kind: "WAIT_STREAM",
      outboundKind: "warmup_turn1",
      gear: WarmupHandshakeHelper.WARMUP_GEAR,
      model: WarmupHandshakeHelper.WARMUP_MODEL,
      prompt: WarmupHandshakeHelper.WARMUP_PROMPT,
      baseline: opts.baseline || { userCount: 0, modelCount: 0, ts: Date.now() },
    };
    return { ok: true, status: WarmupHandshakeHelper.STATUS_WARMING_TAB, initialStep };
  }

  /** Handle Turn-1 READY settlement in WARMING_TAB and dispatch deferred Turn-2 files + prompt. */
  static async handleWarmingTabSettledTurn(ctrl, poll = null, opts = {}) {
    if (!ctrl || !ctrl.state || ctrl.state.status !== WarmupHandshakeHelper.STATUS_WARMING_TAB) {
      return { handled: false, nextStep: null };
    }
    const pending = ctrl.state.warmupPending;
    if (!pending || typeof pending !== "object") {
      ctrl.state.status = "IDLE";
      ctrl.state.statusDetail = "";
      ctrl._persistState?.();
      return { handled: true, promoted: false, nextStep: null };
    }
    const pollErr = String(poll?.error || "").trim();
    const pollState = String(poll?.pageState || "").toUpperCase();
    if (opts.turnFailed || pollErr || pollState === "ERROR_STREAM" || pollState === "ERROR_QUOTA") {
      const errMsg = pollErr || "Turn-1 /neon low warm-up failed before Turn-2 staging.";
      ctrl.state.status = "PAUSED_STREAM_ERROR";
      ctrl.state.statusDetail = errMsg;
      ctrl.state.lastError = errMsg;
      ctrl._persistState?.();
      ctrl._syncHeartbeatRegistration?.();
      ctrl.onStateChange?.(ctrl.state);
      return { handled: true, failed: true, error: errMsg, nextStep: null };
    }
    const readScope = () =>
      String(
        opts.scopePath ||
          ctrl.pathScopeGetter?.() ||
          globalThis.location?.pathname ||
          "/app"
      );
    let mounted = WarmupHandshakeHelper.isChatIdMounted(readScope());
    if (!mounted && opts.waitForChatId !== false) {
      const maxWait = Number(opts.maxChatIdWaitMs ?? WarmupHandshakeHelper.DEFAULT_CHAT_ID_WAIT_MS);
      const pollMs = Math.max(10, Number(opts.chatIdPollMs ?? WarmupHandshakeHelper.DEFAULT_CHAT_ID_POLL_MS));
      const sleepFn =
        typeof opts.sleepFn === "function"
          ? opts.sleepFn
          : typeof ctrl._sleep === "function"
          ? (ms) => ctrl._sleep(ms)
          : null;
      let waited = 0;
      while (!mounted && sleepFn && waited < maxWait) {
        await sleepFn(pollMs);
        waited += pollMs;
        mounted = WarmupHandshakeHelper.isChatIdMounted(readScope());
      }
    }
    if (!mounted) {
      ctrl.state.statusDetail = "Warm-up READY — waiting for /app/<chat_id> mount...";
      ctrl._persistState?.();
      ctrl.onStateChange?.(ctrl.state);
      return { handled: true, waitingForChatId: true, nextStep: null };
    }
    ctrl.syncSessionScopeIfChanged?.();
    const turns = ctrl.getTurns?.() || [];
    const turnCount = Math.max(1, turns.length || Number(poll?.modelCount) || 1);
    const isDiscovery = Boolean(pending.startSprintDiscovery || ctrl.state.seedManifest);
    const deferredSpecs = Array.isArray(pending.fileSpecs) ? pending.fileSpecs.slice() : [];
    const nextStatus = isDiscovery ? "DISCOVERING" : pending.shouldSend ? "RUNNING" : "IDLE";
    Object.assign(ctrl.state, {
      status: nextStatus,
      statusDetail: isDiscovery
        ? "Warm-up complete — staging Turn-2 Recon pack (0/" + (ctrl.state.maxDiscoveryTurns ?? 1) + ")..."
        : "Warm-up complete — staging Turn-2 handoff...",
      warmupPending: null,
      discoveryTurnCount: 0,
      lastProcessedTurnNumber: Math.max(Number(ctrl.state.lastProcessedTurnNumber) || 0, turnCount),
      activeModel: pending.model || ctrl.state.baselineModel || ctrl.state.activeModel,
      updatedAt: Date.now(),
    });
    ctrl._persistState?.();
    ctrl._syncHeartbeatRegistration?.();
    ctrl.onStateChange?.(ctrl.state);
    if (!pending.shouldSend) {
      let stageRes = { ok: true };
      if (typeof ctrl.runtimeMessenger === "function") {
        stageRes = await ctrl.runtimeMessenger({
          type: GemxConfig.MSG.STAGE_AND_SEND,
          fileSpecs: deferredSpecs,
          prompt: pending.prompt,
          gear: pending.gear || "MED",
          ...(pending.model ? { model: pending.model } : {}),
          ...(pending.tier ? { tier: pending.tier } : {}),
          shouldSend: false,
          allowFamilySwitch: Boolean(pending.model),
        });
      } else if (ctrl.injector && typeof ctrl.injector.stageSpecsInComposer === "function") {
        stageRes = await ctrl.injector.stageSpecsInComposer(deferredSpecs, pending.prompt);
      }
      if (isDiscovery) ctrl.state.status = "PAUSED";
      ctrl._persistState?.();
      ctrl.onStateChange?.(ctrl.state);
      return { handled: true, promoted: true, stagedUnsent: true, stageRes, nextStep: null };
    }
    const nextStep = {
      kind: "STAGE_AND_SEND",
      outboundKind: isDiscovery ? "seed_discovery" : "warmup_handoff",
      fileSpecs: deferredSpecs,
      packName: pending.packName || "",
      prompt: pending.prompt,
      gear: pending.gear || "MED",
      ...(pending.model ? { model: pending.model } : {}),
      ...(pending.tier ? { tier: pending.tier } : {}),
      allowFamilySwitch: Boolean(pending.model),
      shouldSend: true,
    };
    return { handled: true, promoted: true, nextStep };
  }
}
