/** Shared in-memory storage, turn builders, and scripted runtime harness for SprintController tests. */

import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintController } from "../../../../lib/javascript/mxy/chatx/SprintController.js";

export const F5 = "\x60".repeat(5);

/** In-memory Web Storage stub for deterministic SprintController sessionStorage tests. */
export class MemSessionStorage {
  /** Initializes an empty backing Map. */
  constructor() {
    this.map = new Map();
  }

  /** Returns the stored string value for key k or null when absent. */
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }

  /** Stores value v coerced to string under key k. */
  setItem(k, v) {
    this.map.set(k, String(v));
  }

  /** Removes key k from the backing Map. */
  removeItem(k) {
    this.map.delete(k);
  }
}

/** Verifies and strips a 5-backtick text capture fence for mock bridge ingest handlers. */
export function unwrapCaptureFenceForMockBridge(rawText = "") {
  const trimmed = String(rawText || "").trim();
  assert.match(trimmed, /^`{5}text\n[\s\S]+\n`{5}$/);
  return trimmed.replace(/^`{5}text\n/, "").replace(/\n`{5}$/, "");
}

/** Builds a synthetic inspected turn object from raw Mode B capture text and turn options. */
export function makeTurnFromRawBlock(turnNumber, rawBlockText, opts = {}) {
  const innerForInspect = SprintController._stripOuterCaptureFence(rawBlockText || "");
  const meta = innerForInspect
    ? GemxConfig.inspectCapturePayload(innerForInspect)
    : {
        isCaptureBlock: false,
        isProbeBlock: false,
        hasReadBlock: false,
        isReadOnlyDiscoveryBlock: false,
        hasAttachBlock: false,
        isAttachOnlyBlock: false,
        hasSprintBlock: false,
        isSprintOnlyBlock: false,
        hasSprintUpdateBlock: false,
        channels: [],
        filePaths: [],
        fileParts: [],
        readPayloads: [],
        readPaths: [],
        attachPayloads: [],
        sprintPayloads: [],
        sprintUpdatePayloads: [],
        hasIncompletePart: false,
        allTagsClosed: false,
        unclosedTag: null,
      };
  const blocks = rawBlockText
    ? [{
        blockId: `t${turnNumber}-b1`,
        turnNumber,
        rawText: rawBlockText,
        lineCount: rawBlockText.split("\n").length,
        byteCount: rawBlockText.length,
        ...meta,
        shouldRunTests: GemxConfig.shouldRunTestsForCapture(meta),
      }]
    : [];
  const visText = opts.rawVisibleText || rawBlockText || "Done.";
  return {
    turnNumber,
    responseEl: {},
    isStreaming: Boolean(opts.isStreaming),
    promptText: opts.promptText || "[MED]\nStep",
    rawVisibleText: visText,
    proseOnlyText: opts.proseOnlyText || "",
    preCodeProse: opts.preCodeProse || "",
    hasBottomActionBar: opts.hasBottomActionBar !== false,
    visibleOutputChars: visText.length,
    thinking: opts.thinking || { thoughtChars: 120, thoughtTokens: 30, isThinkingActive: false },
    captureBlocks: blocks,
    telemetry: opts.telemetry || { present: true, compacted: false },
    failureVerdict: opts.failureVerdict || { isFailed: false },
  };
}

/** Builds a two-batch sample SPRINT manifest across common, gemx, and config. */
export function buildSampleManifest() {
  return {
    sprint_id: "demo-safe-sprint",
    title: "Demo Safe-Branch Sprint",
    target_projects: ["core", "chatx", "config"],
    batches: [
      {
        id: "1",
        title: "Common Helper",
        gear: "MED",
        expected_files: [
          "core/package.json",
          "core/lib/javascript/mxy/core/sprint/DemoHelper.js",
        ],
        run_tests: true,
        prompt: "Implement DemoHelper and update package.json.",
      },
      {
        id: "2",
        title: "GemX Integration & Prompt",
        gear: "HIGH",
        expected_files: [
          "chatx/lib/javascript/mxy/chatx/DemoView.js",
          "chatx/tests/javascript/mxy/chatx/TestDemoView.js",
        ],
        run_tests: true,
        prompt: "Implement DemoView and unit tests.",
      },
    ],
  };
}

function _makePollTick(pageState, userCount, modelCount, overrides = {}) {
  return {
    pageState,
    userCount,
    modelCount,
    hasNewUserTurn: true,
    hasNewModelTurn: modelCount >= userCount,
    stopVisible: false,
    thinkingActive: false,
    uploadInProgress: false,
    hasBottomActionBar: false,
    visibleChars: 0,
    thoughtChars: 0,
    activeErrorTexts: [],
    quotaErrorDetected: false,
    hardStopDetected: false,
    inlineErrorDetected: false,
    streamErrorDetected: false,
    ...overrides,
  };
}

/** Returns the standard 4-tick pre-mount -> streaming -> settled poll sequence for nextTurnNum. */
export function defaultSettledPollsForTurn(nextTurnNum, hasBottomActionBar = true) {
  const settled = _makePollTick("COMPLETE", nextTurnNum, nextTurnNum, {
    hasBottomActionBar,
    visibleChars: 350,
    thoughtChars: 120,
  });
  return [
    _makePollTick("SUBMITTED_PRE_MOUNT", nextTurnNum, nextTurnNum - 1),
    _makePollTick("STREAMING", nextTurnNum, nextTurnNum, {
      stopVisible: true,
      visibleChars: 90,
      thoughtChars: 40,
    }),
    settled,
    { ...settled },
  ];
}

async function _dispatchHarnessMessage(ctx, msg) {
  const { turns, sentMessages, pollHistory, scriptedModelReplyFn, extra } = ctx;
  if (msg.type === GemxConfig.MSG.SLEEP_MS) return { ok: true };
  if (msg.type === GemxConfig.MSG.CAPTURE_TURN_BASELINE) {
    return {
      userCount: turns.length,
      modelCount: turns.length,
      lastTurnFp: { count: turns.length, tail: "" },
      ts: Date.now(),
    };
  }
  if (msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB) {
    sentMessages.push(msg);
    if (extra.onStageAndSend) {
      const customSend = await extra.onStageAndSend(msg, sentMessages.length);
      if (customSend) return customSend;
    }
    if (ctx.currentPath === "/u/1/app") ctx.currentPath = "/u/1/app/chat_sprint_1";
    const nextTurnNum = turns.length + 1;
    const scripted = await scriptedModelReplyFn(msg, nextTurnNum, sentMessages.length);
    if (scripted.turn) turns.push(scripted.turn);
    if (scripted.ledgerPatch) ctx.ledgerState = { ...ctx.ledgerState, ...scripted.ledgerPatch };
    ctx.pendingPollQueue = Array.isArray(scripted.polls)
      ? scripted.polls.slice()
      : defaultSettledPollsForTurn(nextTurnNum, scripted.hasBottomActionBar !== false);
    return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false };
  }
  if (msg.type === GemxConfig.MSG.POLL_TURN_STREAM) {
    const nextPoll = ctx.pendingPollQueue.length > 1
      ? ctx.pendingPollQueue.shift()
      : ctx.pendingPollQueue[0] || {
          pageState: "IDLE", hasNewUserTurn: false, hasNewModelTurn: false,
          stopVisible: false, thinkingActive: false, uploadInProgress: false,
        };
    pollHistory.push(nextPoll);
    if (typeof extra.onPollTick === "function") extra.onPollTick(nextPoll, pollHistory.length, turns);
    return nextPoll;
  }
  if (msg.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB) {
    sentMessages.push(msg);
    if (extra.onTriggerSend) {
      return await extra.onTriggerSend(msg, turns, (p) => { ctx.pendingPollQueue = p; });
    }
    return { ok: true };
  }
  if (msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF) {
    sentMessages.push(msg);
    if (extra.onHandoff) return await extra.onHandoff(msg);
    return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false, tabId: 777 };
  }
  if (msg.type === GemxConfig.MSG.LAUNCH_SEED_SPRINT) {
    sentMessages.push(msg);
    if (extra.onLaunchSeed) return await extra.onLaunchSeed(msg);
    return { ok: true, sent: true, statusCode: GemxConfig.PICKER_STATUS.VERIFIED, quotaDowngraded: false, tabId: 778 };
  }
  return { ok: true };
}

/** Creates a scripted SprintController runtimeMessenger, turn array, and KV ledger test harness. */
export function createScriptedHarness(scriptedModelReplyFn, extra = {}) {
  const ctx = {
    turns: extra.initialTurns ? extra.initialTurns.slice() : [],
    sentMessages: [],
    verifiedEfforts: [],
    pollHistory: [],
    scriptedModelReplyFn,
    extra,
    store: extra.sessionStore || new MemSessionStorage(),
    currentPath: extra.initialPath || "/u/1/app",
    pendingPollQueue: Array.isArray(extra.initialPolls) ? extra.initialPolls.slice() : [],
    ledgerState: {
      band: "GREEN",
      effectiveContextTokens: 220000,
      compactedDetected: false,
      activeBaseHashes: {},
      ...(extra.initialLedger || {}),
    },
  };
  return {
    turns: ctx.turns,
    sentMessages: ctx.sentMessages,
    verifiedEfforts: ctx.verifiedEfforts,
    pollHistory: ctx.pollHistory,
    store: ctx.store,
    getPath: () => ctx.currentPath,
    setPath: (p) => { ctx.currentPath = p; },
    getLedger: () => ctx.ledgerState,
    setLedger: (patch) => { ctx.ledgerState = { ...ctx.ledgerState, ...patch }; },
    setPolls: (polls) => { ctx.pendingPollQueue = polls.slice(); },
    runtimeMessenger: (msg) => _dispatchHarnessMessage(ctx, msg),
    recordVerifiedEffort: (g) => ctx.verifiedEfforts.push(g),
  };
}
