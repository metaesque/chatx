import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { SprintExecutionGatekeeper } from "./SprintExecutionGatekeeper.js";
import { SprintRepairPromotionGuard } from "./SprintRepairPromotionGuard.js";
import { WebTurnReadinessMonitor } from "../core/chromex/WebTurnReadinessMonitor.js";

const BUSY_ERROR_TEXT_RE =
  /\b(?:gemini\s+is\s+still\s+busy|editor[_\s]+busy|cannot\s+adjust\s+(?:thinking|alternate)\s+picker\s+while\s+(?:gemini\s+)?page\s+state\s+is)\b/i;
const BUSY_STATE_EXTRACT_RE =
  /\b(THINKING|STREAMING|UPLOADING|SUBMITTED_PRE_MOUNT)\b/i;
const SUB_REPLY_KIND_RE = /(?:probe_reply|read_reply|read_probe_reply|discovery_)/;
const DOM_BUSY_SEL =
  'button[aria-label*="Stop" i], button.stop-button, [data-test-id="stop-button"], chat-window-content mat-progress-spinner, .thinking-indicator';

/** Waits up to 180s for active streams and auto-ingests Mode B turns. */
export class BusyStreamWaiter {
  static DEFAULT_MAX_WAIT_MS = Math.max(
    WebTurnReadinessMonitor.DEFAULT_SAFETY_BACKSTOP_MS,
    Number(GemxConfig.SPRINT?.FROZEN_STREAM_STALL_MS) || 0
  );
  static DEFAULT_POLL_DELAY_MS = 1200;
  static BUSY_PAGE_STATES = Object.freeze(
    new Set([
      GemxConfig.PAGE_STATES.THINKING,
      GemxConfig.PAGE_STATES.STREAMING,
      GemxConfig.PAGE_STATES.UPLOADING,
      GemxConfig.PAGE_STATES.SUBMITTED_PRE_MOUNT,
    ])
  );

  /** Returns true when pageState is an active Gemini stream or think state. */
  static isBusyPageState(pageState = "") {
    const clean = String(pageState || "").trim().toUpperCase();
    return BusyStreamWaiter.BUSY_PAGE_STATES.has(clean);
  }

  /** Extracts a busy Gemini page state from a stage response or error string. */
  static extractBusyPageState(resOrErr = null) {
    if (!resOrErr) return "";
    if (typeof resOrErr === "object") {
      const direct = String(resOrErr.pageState || "").trim().toUpperCase();
      if (BusyStreamWaiter.isBusyPageState(direct)) return direct;
    }
    const text =
      typeof resOrErr === "string"
        ? resOrErr
        : String(resOrErr.error || resOrErr.logMsg || "");
    const match = text.match(BUSY_STATE_EXTRACT_RE);
    return match ? match[1].toUpperCase() : "";
  }

  /** Returns true when a stage/send result failed due to an active stream. */
  static isBusyStageResult(sendRes = null) {
    if (!sendRes || typeof sendRes !== "object") return false;
    const code = String(sendRes.statusCode || "").trim().toUpperCase();
    if (code === GemxConfig.PICKER_STATUS.EDITOR_BUSY) return true;
    const msg = String(sendRes.error || sendRes.logMsg || "");
    return BUSY_ERROR_TEXT_RE.test(msg);
  }

  /** Evaluates a stream-poll payload via WebTurnReadinessMonitor structural signals. */
  static evaluatePollReadiness(poll = null, opts = {}) {
    const backstopMs =
      Number(opts?.safetyBackstopMs) > 0
        ? Math.trunc(Number(opts.safetyBackstopMs))
        : BusyStreamWaiter.DEFAULT_MAX_WAIT_MS;
    if (!poll || typeof poll !== "object") {
      return {
        ready: true,
        busy: false,
        completed: false,
        timedOut: false,
        hasError: false,
        phantomStopCleared: false,
        state: WebTurnReadinessMonitor.STATES.IDLE,
        reason: "empty_poll",
        idleMs: 0,
        safetyBackstopMs: backstopMs,
        signals: null,
      };
    }
    const ps = String(poll.pageState || "").trim().toUpperCase();
    const busyFlow = Boolean(
      BusyStreamWaiter.isBusyPageState(ps) ||
        poll.uploadInProgress ||
        poll.charVelocityActive ||
        poll.turnInFlight
    );
    const enriched = busyFlow ? { ...poll, turnInFlight: true } : poll;
    const evalOpts = { safetyBackstopMs: backstopMs, ...opts };
    const verdict =
      opts?.monitor instanceof WebTurnReadinessMonitor
        ? opts.monitor.observe(enriched, evalOpts)
        : WebTurnReadinessMonitor.evaluateReadiness(enriched, evalOpts);
    if (
      (poll.uploadInProgress || poll.charVelocityActive) &&
      !verdict.timedOut &&
      !verdict.hasError
    ) {
      return {
        ...verdict,
        ready: false,
        busy: true,
        completed: false,
        state: WebTurnReadinessMonitor.STATES.STREAMING,
        reason: poll.uploadInProgress ? "upload_in_progress" : "char_velocity_active",
      };
    }
    return verdict;
  }

  /** Returns true when a POLL_TURN_STREAM snapshot indicates active work. */
  static isActiveBusyPoll(poll = null, opts = {}) {
    if (!poll || typeof poll !== "object") return false;
    const verdict =
      opts?.verdict && typeof opts.verdict === "object"
        ? opts.verdict
        : BusyStreamWaiter.evaluatePollReadiness(poll, opts);
    return Boolean(verdict?.busy);
  }

  /** Returns true when turns or DOM show an active stream before staging. */
  static hasPreStageBusySignal(ctrl, opts = {}) {
    if (opts?.waitForIdleBeforeStage === true) return true;
    if (opts?.structuralSignals && typeof opts.structuralSignals === "object") {
      return WebTurnReadinessMonitor.isBusySnapshot(opts.structuralSignals, {
        safetyBackstopMs: BusyStreamWaiter.DEFAULT_MAX_WAIT_MS,
        ...opts,
      });
    }
    const turns = Array.isArray(ctrl?.getTurns?.()) ? ctrl.getTurns() : [];
    const lastTurn = turns.length > 0 ? turns[turns.length - 1] : null;
    if (
      lastTurn &&
      (lastTurn.isStreaming ||
        lastTurn.thinking?.isThinking ||
        lastTurn.thinking?.isThinkingActive)
    ) {
      return true;
    }
    const doc = ctrl?.doc;
    if (!doc || typeof doc.querySelectorAll !== "function") return false;
    const spec = WebTurnReadinessMonitor.getAdapterSpec(
      opts?.provider || ctrl?.provider || "gemini"
    );
    const sel = spec?.stopAffordance
      ? `${DOM_BUSY_SEL}, ${spec.stopAffordance}`
      : DOM_BUSY_SEL;
    for (const el of Array.from(doc.querySelectorAll(sel) || [])) {
      if (!el || el.hidden || el.disabled) continue;
      if (el.getAttribute?.("aria-disabled") === "true") continue;
      if (el.getAttribute?.("aria-hidden") === "true") continue;
      if (el.id === "wmc-gemx-root" || el.getAttribute?.("data-gemx-injected")) continue;
      if (el.closest?.("#wmc-gemx-root, [data-gemx-injected]")) continue;
      const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
      if (!rect || rect.width > 0) return true;
    }
    return false;
  }

  /** Resolves busy-wait timeout (default 600s) and poll interval settings. */
  static resolveWaitConfig(ctrl, opts = {}) {
    const rawMax =
      opts?.maxWaitMs !== undefined ? opts.maxWaitMs : ctrl?.editorBusyTimeoutMs;
    const baseMax =
      rawMax !== undefined && rawMax !== null
        ? Math.max(0, Number(rawMax) || 0)
        : BusyStreamWaiter.DEFAULT_MAX_WAIT_MS;
    const deducted = Math.max(0, Number(opts?.deductWaitedMs) || 0);
    const maxWaitMs = Math.max(0, baseMax - deducted);
    const rawDelay =
      opts?.delayMs !== undefined ? opts.delayMs : ctrl?.editorBusyRetryDelayMs;
    const delayMs =
      rawDelay !== undefined && rawDelay !== null
        ? Math.max(0, Number(rawDelay) || 0)
        : BusyStreamWaiter.DEFAULT_POLL_DELAY_MS;
    const stepMs = Number(opts?.stepMs) > 0 ? Number(opts.stepMs) : delayMs > 0 ? delayMs : 1500;
    return { maxWaitMs, delayMs, stepMs };
  }

  /** Polls GEMX_POLL_TURN_STREAM with an ambient zero-turn baseline. */
  static async pollAmbientStream(ctrl) {
    if (typeof ctrl?.runtimeMessenger !== "function") return null;
    try {
      return await ctrl.runtimeMessenger({
        type: GemxConfig.MSG.POLL_TURN_STREAM,
        baseline: { userCount: 0, modelCount: 0 },
      });
    } catch (_) {
      return null;
    }
  }

  /** Refreshes DOM and intercepts newly settled Mode B or discovery blocks. */
  static async interceptSettledBlocks(ctrl, outboundKind = "", opts = {}) {
    if (!ctrl) return { intercepted: false, halted: false, nextStep: null };
    ctrl.onRefreshDom?.();
    if (
      opts?.clearInitialCommit &&
      ctrl._awaitingInitialStageCommit &&
      BusyStreamWaiter._hasNewlySettledBlock(ctrl, opts.preSettledKeys)
    ) {
      ctrl._awaitingInitialStageCommit = false;
    }
    const coordCls =
      typeof ctrl._resolveCoordinatorClass === "function"
        ? await ctrl._resolveCoordinatorClass()
        : ctrl.constructor?._CoordinatorClass || null;
    const wakeGate = coordCls
      ? await coordCls.guardPreSendUnappliedBlocks(ctrl)
      : { intercepted: false };
    if (wakeGate?.intercepted) {
      ctrl._awaitingInitialStageCommit = false;
      if (ctrl._loopRunning && wakeGate.nextStep) {
        ctrl._interceptedNextStep = wakeGate.nextStep;
      }
      return {
        intercepted: true,
        halted: Boolean(wakeGate.halted),
        nextStep: wakeGate.nextStep || null,
      };
    }
    const isSub = SUB_REPLY_KIND_RE.test(String(outboundKind || ""));
    if (opts?.clearSubturnFailures && isSub) {
      SprintRepairPromotionGuard.clearSubturnFailureSpecs(ctrl);
    }
    const midDisc = !isSub
      ? await SprintExecutionGatekeeper._interceptMidBatchDiscoveryBeforeStage(ctrl)
      : null;
    if (midDisc?.matched) {
      ctrl._awaitingInitialStageCommit = false;
      if (ctrl._loopRunning && midDisc.nextStep) {
        ctrl._interceptedNextStep = midDisc.nextStep;
      }
      return { intercepted: true, halted: false, nextStep: midDisc.nextStep || null };
    }
    return { intercepted: false, halted: false, nextStep: null };
  }

  /** Waits up to 600s across structural DOM polls until the turn settles. */
  static async waitForActiveStreamToSettle(ctrl, opts = {}) {
    const { maxWaitMs, delayMs, stepMs } = BusyStreamWaiter.resolveWaitConfig(ctrl, opts);
    const safetyBackstopMs = maxWaitMs > 0 ? maxWaitMs : BusyStreamWaiter.DEFAULT_MAX_WAIT_MS;
    const monitor =
      opts?.readinessMonitor instanceof WebTurnReadinessMonitor
        ? opts.readinessMonitor
        : new WebTurnReadinessMonitor({
            provider: opts?.provider || ctrl?.provider || "gemini",
            safetyBackstopMs,
          });
    const boundNow =
      typeof opts?.nowFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(
            opts.nowFn,
            opts.nowReceiver || ctrl?.win || globalThis
          )
        : null;
    const gear = ModelTierExecutionHelper.normalizeGear(opts?.gear, "MED") || "MED";
    let lastPageState = BusyStreamWaiter.extractBusyPageState(opts?.initialPageState) || "STREAMING";
    let waitedMs = 0;
    let polls = 0;
    let sawActiveBusyPoll = false;
    let settled = false;
    let backstopTimedOut = false;
    let lastPoll = null;
    let lastVerdict = null;

    while (!ctrl?._pauseRequested && waitedMs < maxWaitMs) {
      if (ctrl?.state) {
        ctrl.state.statusDetail =
          "⏳ Waiting for Gemini (" +
          lastPageState +
          ") to reach IDLE before submitting [" +
          gear +
          "]…";
      }
      ctrl?._emitStateChange?.();
      await BusyStreamWaiter._sleep(ctrl, delayMs);
      waitedMs += stepMs;
      if (ctrl?._pauseRequested || typeof ctrl?.runtimeMessenger !== "function") break;
      const poll = await BusyStreamWaiter.pollAmbientStream(ctrl);
      polls += 1;
      lastPoll = poll;
      const nowMs = boundNow ? boundNow() : undefined;
      const verdict = BusyStreamWaiter.evaluatePollReadiness(poll, {
        monitor,
        safetyBackstopMs,
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      lastVerdict = verdict;
      const ps = String(poll?.pageState || "").trim().toUpperCase();
      if (!BusyStreamWaiter.isActiveBusyPoll(poll, { verdict })) {
        if (verdict?.timedOut) {
          backstopTimedOut = true;
        } else {
          settled = true;
        }
        break;
      }
      sawActiveBusyPoll = true;
      if (ps) lastPageState = ps;
      else if (verdict?.state) lastPageState = verdict.state;
    }
    if (settled && !ctrl?._pauseRequested) ctrl?.onRefreshDom?.();
    return {
      settled,
      timedOut: Boolean(
        backstopTimedOut || (!settled && !ctrl?._pauseRequested && waitedMs >= maxWaitMs)
      ),
      paused: Boolean(ctrl?._pauseRequested),
      waitedMs,
      polls,
      sawActiveBusyPoll,
      lastPageState,
      lastPoll,
      readiness: lastVerdict,
      structuralSignals: lastVerdict?.signals || null,
    };
  }

  /** Holds pre-stage submission while busy and auto-ingests settled blocks. */
  static async waitBeforeStage(ctrl, rawOpts = {}) {
    const kind = String(rawOpts?.outboundKind || "");
    const preSettledKeys = BusyStreamWaiter._collectSettledBlockKeys(ctrl);
    if (ctrl) ctrl._preStageSettledKeys = preSettledKeys;
    const initGate = await BusyStreamWaiter.interceptSettledBlocks(ctrl, kind, {
      clearSubturnFailures: true,
    });
    if (initGate.intercepted) {
      if (ctrl) {
        ctrl._preStageBusyWaitedMs = 0;
        ctrl._preStageSettledKeys = null;
      }
      return { intercepted: true, nextStep: initGate.nextStep, waitedMs: 0 };
    }
    if (
      ctrl?._pauseRequested ||
      typeof ctrl?.runtimeMessenger !== "function" ||
      !BusyStreamWaiter.hasPreStageBusySignal(ctrl, rawOpts)
    ) {
      if (ctrl) ctrl._preStageBusyWaitedMs = 0;
      return { intercepted: false, nextStep: null, waitedMs: 0 };
    }
    const waitRes = await BusyStreamWaiter.waitForActiveStreamToSettle(ctrl, {
      ...rawOpts,
      gear: rawOpts?.gear || ctrl?.getCurrentBatch?.()?.gear || "MED",
      initialPageState: "STREAMING",
    });
    if (ctrl) ctrl._preStageBusyWaitedMs = waitRes.waitedMs;
    if (ctrl?._pauseRequested) {
      return { intercepted: false, nextStep: null, waitedMs: waitRes.waitedMs };
    }
    const postGate = await BusyStreamWaiter.interceptSettledBlocks(ctrl, kind, {
      clearInitialCommit: true,
      preSettledKeys,
    });
    if (postGate.intercepted && ctrl) ctrl._preStageSettledKeys = null;
    return {
      intercepted: postGate.intercepted,
      nextStep: postGate.nextStep,
      waitedMs: waitRes.waitedMs,
      settledFromBusy: waitRes.settled,
      timedOut: waitRes.timedOut,
    };
  }

  /** Retries stage-and-send across 180s active polls and intercepts blocks. */
  static async retryWhileEditorBusy(ctrl, outboundRecord, initialRes = null) {
    const preWaited = Math.max(0, Number(ctrl?._preStageBusyWaitedMs) || 0);
    const preSettledKeys =
      ctrl?._preStageSettledKeys instanceof Set
        ? ctrl._preStageSettledKeys
        : BusyStreamWaiter._collectSettledBlockKeys(ctrl);
    if (ctrl) {
      ctrl._preStageBusyWaitedMs = 0;
      ctrl._preStageSettledKeys = null;
    }
    const { maxWaitMs, delayMs, stepMs } = BusyStreamWaiter.resolveWaitConfig(ctrl, {
      deductWaitedMs: preWaited,
    });
    const hadStreamingTurn = BusyStreamWaiter.hasPreStageBusySignal(ctrl);
    let lastBusy = BusyStreamWaiter._normalizeBusyResult(initialRes);
    let waitedMs = 0;
    let sawAnyActiveBusyPoll = false;

    while (!ctrl?._pauseRequested && waitedMs < maxWaitMs) {
      const waitRes = await BusyStreamWaiter.waitForActiveStreamToSettle(ctrl, {
        maxWaitMs: maxWaitMs - waitedMs,
        delayMs,
        stepMs,
        gear: outboundRecord?.gear || "MED",
        initialPageState: BusyStreamWaiter.extractBusyPageState(lastBusy) || "STREAMING",
      });
      waitedMs += waitRes.waitedMs;
      if (waitRes.sawActiveBusyPoll) sawAnyActiveBusyPoll = true;
      if (waitRes.lastPageState) lastBusy = { ...lastBusy, pageState: waitRes.lastPageState };
      if (ctrl?._pauseRequested) break;

      const wakeGate = await BusyStreamWaiter.interceptSettledBlocks(
        ctrl,
        outboundRecord?.outboundKind,
        { clearInitialCommit: hadStreamingTurn || sawAnyActiveBusyPoll, preSettledKeys }
      );
      if (wakeGate.intercepted) {
        return {
          ok: false,
          sent: false,
          interceptedByUnappliedGate: true,
          nextStep: wakeGate.nextStep || null,
        };
      }
      if (waitRes.timedOut && waitedMs >= maxWaitMs) break;
      await BusyStreamWaiter._refreshBaselineIfAdvanced(ctrl, outboundRecord, waitRes.lastPoll);
      const nextRes = await ctrl._dispatchRawStageAndSend(outboundRecord);
      if (nextRes === undefined) return lastBusy;
      const shouldSend = outboundRecord?.shouldSend !== false;
      const kind =
        !nextRes || !nextRes.ok || (shouldSend && nextRes.sent === false)
          ? ctrl.constructor._classifySendFailureStatus(nextRes)
          : null;
      if (kind !== GemxConfig.PICKER_STATUS.EDITOR_BUSY) return nextRes;
      lastBusy = BusyStreamWaiter._normalizeBusyResult(nextRes, lastBusy.pageState);
      if (!waitRes.sawActiveBusyPoll && !sawAnyActiveBusyPoll) break;
    }
    return BusyStreamWaiter._finalizeTimeoutBusyResult(lastBusy, maxWaitMs + preWaited);
  }

  static _collectSettledBlockKeys(ctrl) {
    const keys = new Set();
    const turns = Array.isArray(ctrl?.getTurns?.()) ? ctrl.getTurns() : [];
    for (let tIdx = 0; tIdx < turns.length; tIdx += 1) {
      const turn = turns[tIdx];
      if (
        !turn ||
        turn.isStreaming ||
        turn.thinking?.isThinking ||
        turn.thinking?.isThinkingActive
      ) {
        continue;
      }
      const blocks = Array.isArray(turn.captureBlocks) ? turn.captureBlocks : [];
      for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
        const blk = blocks[bIdx];
        if (!blk || !blk.isCaptureBlock || blk.allTagsClosed === false) continue;
        keys.add(String(blk.blockId || `${turn.turnNumber ?? tIdx}:${bIdx}`));
      }
    }
    return keys;
  }

  static _hasNewlySettledBlock(ctrl, preSettledKeys = null) {
    if (!(preSettledKeys instanceof Set)) return false;
    for (const key of BusyStreamWaiter._collectSettledBlockKeys(ctrl)) {
      if (!preSettledKeys.has(key)) return true;
    }
    return false;
  }

  static _normalizeBusyResult(res, fallbackPageState = "") {
    const src = res && typeof res === "object" ? { ...res } : { ok: false, sent: false };
    const ps = BusyStreamWaiter.extractBusyPageState(src) || fallbackPageState;
    if (ps && !src.pageState) src.pageState = ps;
    if (!src.statusCode || src.statusCode === GemxConfig.PICKER_STATUS.VERIFIED) {
      src.statusCode = GemxConfig.PICKER_STATUS.EDITOR_BUSY;
    }
    return src;
  }

  static _finalizeTimeoutBusyResult(lastBusy, totalWindowMs) {
    const out = BusyStreamWaiter._normalizeBusyResult(lastBusy);
    const rawMsg = String(out.logMsg || out.error || "");
    if (!rawMsg || /gemini\s+is\s+still\s+busy/i.test(rawMsg)) {
      const fallbackMs = BusyStreamWaiter.DEFAULT_MAX_WAIT_MS;
      const secs = Math.max(1, Math.round((Number(totalWindowMs) || fallbackMs) / 1000));
      const ps = out.pageState || "active turn";
      out.logMsg =
        "Paused — Gemini editor stayed busy (" + ps + ") after " + secs + "s retry window.";
    }
    return out;
  }

  static async _refreshBaselineIfAdvanced(ctrl, outboundRecord, lastPoll) {
    if (!outboundRecord || typeof ctrl?._captureTurnBaseline !== "function") return;
    const prevModelCount = Number(outboundRecord.baseline?.modelCount) || 0;
    const curModelCount = Number(lastPoll?.modelCount) || 0;
    if (curModelCount > prevModelCount) {
      outboundRecord.baseline = await ctrl._captureTurnBaseline();
    }
  }

  static async _sleep(ctrl, delayMs) {
    const ms = Math.max(0, Number(delayMs) || 0);
    if (typeof ctrl?._sleep === "function") {
      await ctrl._sleep(ms);
      return;
    }
    if (typeof ctrl?.sleepFn === "function") {
      if (ctrl.sleepReceiver) {
        const boundSleep = BinaryMediaSpecHydrator.bindHostCallable(ctrl.sleepFn, ctrl.sleepReceiver);
        if (boundSleep) {
          await boundSleep(ms);
          return;
        }
      }
      await ctrl.sleepFn(ms);
      return;
    }
    if (ms > 0) {
      const hostWin = ctrl?.win || globalThis.window || globalThis;
      const boundSet =
        BinaryMediaSpecHydrator.bindHostCallable(hostWin?.setTimeout, hostWin) ||
        BinaryMediaSpecHydrator.bindHostCallable(globalThis?.setTimeout, globalThis);
      if (boundSet) await new Promise((resolve) => boundSet(resolve, ms));
    }
  }
}
