/** Executes unified 1-pass 1.2s/turn manual Harvest with thought-skip and sidebar-rename sync. */

import { GeminiHarvestTurnCache } from "./GeminiHarvestTurnCache.js";
import { GemxConfig } from "./GemxConfig.js";
import { HarvestSettlementThinkingHelper } from "./HarvestSettlementThinkingHelper.js";
import { TurnAndThoughtInspector } from "./TurnAndThoughtInspector.js";
import { GeminiPageStateMonitor } from "../core/chromex/GeminiPageStateMonitor.js";

/** Orchestrates single-pass top-to-bottom Harvest walks, pacing, and sidebar title sync. */
export class HarvestSinglePass {
  static DEFAULT_TURN_PACE_MS = 1200;
  static DEFAULT_ARCHIVE_TIMEOUT_MS = GemxConfig.BRIDGE.ARCHIVE_CHAT_TIMEOUT_MS || 90000;

  /** Resolves per-turn pacing in ms (default 1200ms on single-pass/thought harvest). */
  static resolveTurnPaceMs(harvester, opts = {}) {
    if (opts.turnPaceMs !== undefined && opts.turnPaceMs !== null) {
      return Math.max(0, Number(opts.turnPaceMs) || 0);
    }
    if (harvester?.turnPaceMs !== undefined && harvester?.turnPaceMs !== null) {
      return Math.max(0, Number(harvester.turnPaceMs) || 0);
    }
    if (opts.singlePass === true) return HarvestSinglePass.DEFAULT_TURN_PACE_MS;
    if (!opts.includeThoughts && !opts.expandSidePanel) return 0;
    if (Number(harvester?.stepDelayMs) === 0 && Number(harvester?.expandDelayMs) === 0) return 0;
    return HarvestSinglePass.DEFAULT_TURN_PACE_MS;
  }

  /** Returns skip=true when thinking text is already captured or already expanded in respEl. */
  static isThinkingAlreadyCapturedOrExpanded(respEl, existingThought = null) {
    if (String(existingThought?.thinking_markdown || "").trim()) {
      return { skip: true, reason: "already_captured", thought: existingThought };
    }
    if (!respEl || typeof respEl.querySelectorAll !== "function") {
      return { skip: false, reason: "", thought: null };
    }
    const extracted = HarvestSettlementThinkingHelper.extractThoughtTextAndHeadings(respEl, {
      filterTopLevelFn: TurnAndThoughtInspector.filterTopLevelElements,
    });
    const body = String(extracted?.thinking_markdown || "").trim();
    if (body) {
      return {
        skip: true,
        reason: "already_expanded",
        thought: {
          thinking_markdown: body,
          thought_duration_sec: extracted.thought_duration_sec ?? null,
          step_headings: Array.isArray(extracted.step_headings) ? extracted.step_headings.slice() : [],
          has_no_thinking_menu: false,
        },
      };
    }
    return { skip: false, reason: "", thought: null };
  }

  /** Resolves effective title and force_title flag, detecting live sidebar renames for chatId. */
  static resolveTitleSync(harvester, chatId, opts = {}) {
    const cid = String(chatId || "").trim().toLowerCase();
    const titleOverride = String(opts.titleOverride || opts.canonicalTitle || "").trim();
    const sidebarTitle =
      harvester?.constructor?.extractCustomChatTitle?.(harvester.doc, cid) || "";
    const prevTitle = String(
      opts.previousTitle ?? harvester?._lastHarvestedTitleByChat?.get?.(cid) ?? ""
    ).trim();
    const sidebarRenamed = Boolean(
      !titleOverride &&
        sidebarTitle &&
        ((prevTitle && sidebarTitle !== prevTitle) || opts.syncSidebarRename === true)
    );
    const explicitForce = opts.forceTitle ?? opts.force_title;
    const forceTitle =
      explicitForce !== undefined ? Boolean(explicitForce) : Boolean(titleOverride || sidebarRenamed);
    const title = titleOverride || String(opts.title || "").trim() || sidebarTitle;
    const canonicalTitle = titleOverride || (sidebarRenamed ? sidebarTitle : "");
    return { title, canonicalTitle, forceTitle, sidebarTitle, previousTitle: prevTitle, sidebarRenamed };
  }

  /** Records the last synced title for chatId so subsequent sidebar renames trigger force_title. */
  static recordSyncedTitle(harvester, chatId, title = "") {
    const cid = String(chatId || "").trim().toLowerCase();
    const clean = String(title || "").trim();
    if (!harvester || !cid || !clean) return false;
    if (!(harvester._lastHarvestedTitleByChat instanceof Map)) {
      harvester._lastHarvestedTitleByChat = new Map();
    }
    harvester._lastHarvestedTitleByChat.set(cid, clean);
    return true;
  }

  /** Pushes a lightweight /archive-chat title sync when the sidebar title changed for chatId. */
  static async syncSidebarRename(harvester, opts = {}) {
    const chatId =
      opts.chatId ||
      harvester?.constructor?.extractChatId?.(
        opts.url || harvester?.win?.location?.href || harvester?.win?.location?.pathname || ""
      );
    if (!chatId) return { ok: false, renamed: false, error: "No active chatId." };
    const sync = HarvestSinglePass.resolveTitleSync(harvester, chatId, opts);
    if (!sync.sidebarRenamed && !opts.force) {
      if (sync.title) HarvestSinglePass.recordSyncedTitle(harvester, chatId, sync.title);
      return { ok: true, renamed: false, chatId, title: sync.title };
    }
    if (!sync.title || typeof harvester?.bridge?.archiveChat !== "function") {
      return { ok: false, renamed: false, chatId, title: sync.title, error: "Bridge unavailable." };
    }
    const timeoutMs =
      opts.archiveSaveTimeoutMs ??
      harvester.archiveSaveTimeoutMs ??
      HarvestSinglePass.DEFAULT_ARCHIVE_TIMEOUT_MS;
    const payload = {
      chat_id: chatId,
      title: sync.title,
      canonical_title: sync.canonicalTitle || sync.title,
      force_title: true,
      capture_source: "gemx_harvest",
      url: String(opts.url || harvester?.win?.location?.href || `https://gemini.google.com/app/${chatId}`),
      ...(typeof harvester.resolveAccountIdentity === "function" ? harvester.resolveAccountIdentity() : {}),
      turns: [],
    };
    const res = await harvester.bridge.archiveChat(payload, { timeoutMs });
    if (res?.ok) HarvestSinglePass.recordSyncedTitle(harvester, chatId, sync.title);
    return { ok: Boolean(res?.ok), renamed: Boolean(res?.ok), chatId, title: sync.title, data: res?.data || null };
  }

  static async _resolveTurnThought(harvester, respEl, memo, ctx) {
    const { chatId, key, forceReharvest, noThinkingKeys, wantDeep, walkOpts } = ctx;
    const existingThought = forceReharvest ? null : harvester._getCachedThinking(chatId, key, memo);
    const cachedThought = forceReharvest
      ? null
      : existingThought ||
        (wantDeep ? memo.respMemo?.thoughtDeep : memo.respMemo?.thoughtFast || memo.respMemo?.thoughtDeep);
    const capturedCheck = forceReharvest
      ? { skip: false, thought: null }
      : HarvestSinglePass.isThinkingAlreadyCapturedOrExpanded(respEl, cachedThought);
    if (capturedCheck.skip && capturedCheck.thought) return { thought: capturedCheck.thought, cached: true };
    const skipMoreProbe =
      !forceReharvest && (Boolean(existingThought?.thinking_markdown) || (wantDeep && noThinkingKeys.has(key)));
    const thought = await harvester.extractThinkingPayload(respEl, {
      chatId,
      turnKey: key,
      noThinkingKeys,
      forceReharvest,
      existingThought,
      expandInline: Boolean(walkOpts.expandInline),
      expandMoreMenu: Boolean(walkOpts.expandMoreMenu) && !skipMoreProbe,
      expandSidePanel: Boolean(walkOpts.expandSidePanel) && !skipMoreProbe,
    });
    return { thought, cached: false };
  }

  static async _paceBeforeNextTurn(harvester, walkOpts) {
    const paceMs = Math.max(0, Number(walkOpts.turnPaceMs) || 0);
    if (paceMs <= 0 || harvester.cancelRequested) return;
    const nowFn = typeof walkOpts.nowFn === "function" ? walkOpts.nowFn : () => Date.now();
    const state = walkOpts._paceState || (walkOpts._paceState = { count: 0, lastTs: null });
    if (state.count > 0 && state.lastTs !== null) {
      const remaining = paceMs - Math.max(0, nowFn() - state.lastTs);
      if (remaining > 0) await harvester.sleepFn(remaining);
    }
    state.count += 1;
    state.lastTs = nowFn();
  }

  /** Collects visible mounted turns in one top-to-bottom pass with 1.2s pacing and thought-skip. */
  static async collectVisibleTurns(harvester, collectedMap, settledKeys, walkOpts = {}) {
    const { userEls, respEls, count } = harvester._queryVisibleTurnPairs();
    const memos = new Array(count);
    const rawKeys = new Array(count);
    const wantDeep = Boolean(walkOpts.expandInline || walkOpts.expandMoreMenu || walkOpts.expandSidePanel);
    const chatId = walkOpts.chatId || "__default__";
    const forceReharvest = Boolean(walkOpts.forceReharvest);
    const noThinkingKeys = walkOpts.noThinkingKeys || harvester._getNoThinkingSet(chatId);
    for (let i = 0; i < count && !harvester.cancelRequested; i++) {
      const uEl = userEls[i] || null;
      const rEl = respEls[i] || null;
      const msgId =
        GeminiPageStateMonitor.extractNodeMessageId(uEl) || GeminiPageStateMonitor.extractNodeMessageId(rEl);
      if (msgId && settledKeys.has(`msg:${msgId}`)) {
        rawKeys[i] = `msg:${msgId}`;
        continue;
      }
      if (uEl && TurnAndThoughtInspector.expandUserPromptIfCollapsed(uEl, harvester.doc) && harvester.expandDelayMs > 0) {
        await harvester.sleepFn(harvester.expandDelayMs);
      }
      const memo = harvester._memoizeTurnPair(uEl, rEl, true, true);
      memos[i] = memo;
      rawKeys[i] =
        memo.baseKey ||
        `fp:${GeminiPageStateMonitor.buildTurnFingerprint({ count: collectedMap.size + i + 1, cleanText: memo.promptMarkdown })}`;
    }
    if (harvester.cancelRequested) return { userEls, respEls, count, keys: [] };
    const keys = GeminiHarvestTurnCache.resolveViewportTurnKeys(rawKeys, walkOpts.walkState);
    const startIdx = walkOpts.afterAnchorKey ? keys.indexOf(walkOpts.afterAnchorKey) + 1 : 0;
    for (let i = startIdx; i < count && !harvester.cancelRequested; i++) {
      const key = keys[i];
      const userEl = userEls[i] || null;
      const respEl = respEls[i] || null;
      if (!key || settledKeys.has(key)) continue;
      const memo = memos[i] || harvester._memoizeTurnPair(userEl, respEl, true, true);
      const hitTurn = forceReharvest ? null : memo.getTurnPayload(wantDeep);
      if (!hitTurn) await HarvestSinglePass._paceBeforeNextTurn(harvester, walkOpts);
      if (harvester.cancelRequested) break;
      const resolved = hitTurn
        ? { thought: null, cached: true }
        : await HarvestSinglePass._resolveTurnThought(harvester, respEl, memo, {
            chatId, key, forceReharvest, noThinkingKeys, wantDeep, walkOpts,
          });
      const thought = resolved.thought;
      if (memo?.respMemo && thought && (forceReharvest || !resolved.cached)) {
        if (wantDeep) memo.respMemo.thoughtDeep = thought;
        else memo.respMemo.thoughtFast = thought;
      }
      let payload = GeminiHarvestTurnCache._mergeMemoizedTurn(collectedMap, key, memo, thought, wantDeep);
      if (forceReharvest && thought) {
        payload = {
          ...payload,
          thinking_markdown: thought.thinking_markdown || null,
          thought_duration_sec: thought.thought_duration_sec ?? null,
          step_headings: Array.isArray(thought.step_headings) ? thought.step_headings.slice() : [],
        };
        collectedMap.set(key, payload);
        memo.setTurnPayload?.(wantDeep, payload);
      }
      if (payload.thinking_markdown) harvester._recordHarvestedThought(chatId, key, payload);
      if (memo.actionBar || (payload.prompt_markdown.length > 0 && payload.response_markdown.length > 0)) {
        settledKeys.add(key);
      }
      walkOpts.onProgress?.({ current: collectedMap.size, total: Math.max(collectedMap.size, count) });
    }
    return { userEls, respEls, count, keys };
  }

  static _buildArchivePayload(harvester, chatId, collected, opts, titleSync) {
    const turns = Array.from(collected.values()).map((t, idx) => ({
      ...t,
      ...harvester._resolveTurnTelemetryFields(chatId, idx + 1, {
        promptGear: t.prompt_gear,
        responseMarkdown: t.response_markdown,
        fallbackModel: opts.activeModel,
        fallbackGear: opts.activeGear,
      }),
      turn_index: idx + 1,
    }));
    const payload = {
      chat_id: chatId,
      title: titleSync.title,
      ...(titleSync.canonicalTitle ? { canonical_title: titleSync.canonicalTitle } : {}),
      ...(titleSync.forceTitle ? { force_title: true } : {}),
      url: String(harvester.win?.location?.href || `https://gemini.google.com/app/${chatId}`),
      capture_source: "gemx_harvest",
      sprint_id: opts.sprintId || null,
      ...harvester.resolveAccountIdentity(),
      turns,
    };
    return { turns, payload };
  }

  /** Runs unified 1-pass top-to-bottom Harvest and persists via 90s-timeout /archive-chat. */
  static async run(harvester, opts = {}) {
    if (harvester.harvestInFlight) return { ok: false, error: "Chat harvest already in progress." };
    const chatId = harvester.constructor.extractChatId(
      opts.url || harvester.win?.location?.href || harvester.win?.location?.pathname || ""
    );
    if (!chatId) return { ok: false, error: "Open a saved Gemini conversation (/app/<chat_id>) before harvesting." };
    harvester.harvestInFlight = true;
    harvester.cancelRequested = false;
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    const includeThoughts = Boolean(opts.includeThoughts);
    const expandSidePanel = Boolean(opts.expandSidePanel ?? includeThoughts);
    const forceReharvest = Boolean(opts.forceReharvest);
    const noThinkingKeys = harvester._getNoThinkingSet(chatId);
    if (!forceReharvest) {
      for (const entry of harvester.turnCache.getChatState(chatId)?.prefixEntries || []) {
        if (entry?.turn?.thinking_markdown) harvester._recordHarvestedThought(chatId, entry.key, entry.turn);
      }
    }
    const scroller = harvester.constructor.findConversationScroller(harvester.doc, harvester.win);
    const initialScrollTop = scroller ? Number(scroller.scrollTop) || 0 : 0;
    let skippedAllScroll = false;
    try {
      const prep = await harvester.turnCache.prepareIncrementalWalk(chatId, {
        scroller, doc: harvester.doc, win: harvester.win,
        forceFull: Boolean(opts.forceFull || opts.bypassCache || forceReharvest), includeThoughts,
        peekVisibleKeys: () => harvester._peekVisibleTurnKeys(),
        inspectVisibleBounds: (expKey) =>
          GeminiHarvestTurnCache._inspectVisiblePairsBounds(
            scroller, harvester._queryVisibleTurnPairs(), (u, r) => harvester._memoizeTurnPair(u, r, true, false), expKey
          ),
        sleepFn: harvester.sleepFn, stepDelayMs: harvester.stepDelayMs, prependWaitMs: harvester.prependWaitMs,
        isCancelled: () => harvester.cancelRequested, onProgress,
      });
      skippedAllScroll = Boolean(prep.skipScroll);
      const { collected, settledKeys, walkState } = prep;
      const walkOpts = {
        chatId, forceReharvest, noThinkingKeys, expandInline: includeThoughts,
        expandMoreMenu: includeThoughts || expandSidePanel, expandSidePanel,
        afterAnchorKey: prep.anchorKey || "", startTop: prep.startTop, walkState, onProgress,
        turnPaceMs: HarvestSinglePass.resolveTurnPaceMs(harvester, opts), nowFn: opts.nowFn,
      };
      const firstView = !harvester.cancelRequested
        ? await harvester._collectVisibleTurnsIntoMap(collected, settledKeys, walkOpts)
        : null;
      if (!harvester.cancelRequested && !skippedAllScroll) {
        await harvester._walkScrollerMonotonically(scroller, collected, settledKeys, walkOpts, firstView);
      }
      if (harvester.cancelRequested) {
        return { ok: false, cancelled: true, chatId, turnCount: collected.size, error: "Harvest cancelled." };
      }
      harvester.turnCache.storeHarvest(
        chatId,
        Array.from(collected.entries()).map(([key, turn]) => ({ key, turn, settled: settledKeys.has(key) })),
        { includeThoughts, verifiedFromTop: prep.verifiedFromTop !== false }
      );
      const titleSync = HarvestSinglePass.resolveTitleSync(harvester, chatId, opts);
      const { turns, payload } = HarvestSinglePass._buildArchivePayload(harvester, chatId, collected, opts, titleSync);
      if (!harvester.bridge || typeof harvester.bridge.archiveChat !== "function") {
        return { ok: false, chatId, turns, error: "HodoBridgeClient.archiveChat unavailable." };
      }
      onProgress?.({ current: turns.length, total: turns.length, phase: "archiving", statusText: `Archiving ${turns.length} turns...` });
      if (harvester.cancelRequested) {
        return { ok: false, cancelled: true, chatId, turnCount: turns.length, error: "Harvest cancelled." };
      }
      const timeoutMs =
        opts.archiveSaveTimeoutMs ?? harvester.archiveSaveTimeoutMs ?? HarvestSinglePass.DEFAULT_ARCHIVE_TIMEOUT_MS;
      const saveOut = await harvester._raceArchiveChatSave(payload, timeoutMs);
      if (!saveOut.ok) {
        return {
          ok: false, chatId, turnCount: turns.length,
          ...(saveOut.cancelled ? { cancelled: true } : {}),
          ...(saveOut.timedOut ? { timedOut: true } : {}),
          error: saveOut.error,
        };
      }
      if (!saveOut.res?.ok) return { ok: false, chatId, error: saveOut.res?.error || "Bridge /archive-chat failed." };
      HarvestSinglePass.recordSyncedTitle(harvester, chatId, titleSync.title);
      const srvArchived = Array.isArray(saveOut.res.data?.archived_turns)
        ? saveOut.res.data.archived_turns
        : Array.from({ length: turns.length }, (_, i) => i + 1);
      harvester.liveIndexTracker.seedHighWater(chatId, srvArchived);
      harvester.onTurnArchived?.({
        chatId, archivedTurns: srvArchived,
        savingTurns: Array.isArray(saveOut.res.data?.saving_turns) ? saveOut.res.data.saving_turns : [],
        data: saveOut.res.data || null,
      });
      return {
        ok: true, chatId, title: titleSync.title,
        ...(titleSync.forceTitle ? { forceTitle: true } : {}),
        ...(titleSync.sidebarRenamed ? { sidebarRenamed: true } : {}),
        turnCount: turns.length, cacheHit: prep.cacheHit, cachedTurnCount: prep.cachedCount,
        shorthand: saveOut.res.data?.shorthand || `@chat:${chatId}`, data: saveOut.res.data,
      };
    } finally {
      if (scroller && !skippedAllScroll) scroller.scrollTop = initialScrollTop;
      harvester._cancelSaveResolvers.clear();
      harvester.harvestInFlight = false;
      harvester.cancelRequested = false;
    }
  }
}
