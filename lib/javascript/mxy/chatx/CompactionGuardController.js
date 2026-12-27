import { CompactionDomRescuer } from "./CompactionDomRescuer.js";
import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { GemxConfig } from "./GemxConfig.js";
import { KvGuardStorageAndUiHelper } from "./KvGuardStorageAndUiHelper.js";
import { SprintController } from "./SprintController.js";
import { KvPossessionLedger } from "../core/chromex/KvPossessionLedger.js";

const TAIL_OUTBOUND_CHALLENGE_RE =
  /(?:^|\n)[ \t]*\[WMC-KV\s+t=(\d+)\s+pin=([0-9a-fA-F]{4,16})(?:\s*\|\s*[^\r\n]*?\[KV-ACK:\s*([^\r\n\]]+)\][^\r\n]*)?\][ \t]*$/i;
const ROOT_APP_SCOPE_RE = /^(?:\/u\/\d+)?\/app\/?$/i;

if (SprintController?.STATUS && !SprintController.STATUS.PAUSED_COMPACTED) {
  SprintController.STATUS = Object.freeze({ ...SprintController.STATUS, PAUSED_COMPACTED: "PAUSED_COMPACTED" });
}

/** Coordinates Two-Signal WMC-KV stamping, settled-turn KV-ACK verification, and 1-click DOM rescue. */
export class CompactionGuardController {
  /** Initializes per-chat KV-possession ledgers, sticky storage/UI helper, and HUD/harvester bindings. */
  constructor(opts = {}) {
    this.hud = opts.hud || null;
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.bridge = opts.bridge || this.hud?.bridge || null;
    this.injector = opts.injector || this.hud?.injector || null;
    this.storage = opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.harvester = opts.harvester || null;
    this.cryptoApi = opts.cryptoApi || globalThis.crypto;
    this.getPathScope = typeof opts.getPathScope === "function" ? opts.getPathScope : () => String(this.win?.location?.pathname || "/app");
    this._scopePath = this._normalizeScope(this.getPathScope());
    this._ledgersByScope = new Map();
    this._candidateTurn1Pads = new Map();
    this._ignoredCompactedTurnByScope = new Map();
    this._boundSprintController = null;
    this._dismissedCompactedTurn = null;
    this._syncedCompactedTurn = null;
    this._pausedSyncedScope = null;
    this._lastSummary = this._emptySummary();
    this.storageUi = new KvGuardStorageAndUiHelper({
      doc: this.doc, storage: this.storage,
      defaultEnabled: opts.kvGuardEnabled !== undefined ? Boolean(opts.kvGuardEnabled) : false,
      onNotify: (msg, isErr) => this.hud?.showNotice?.(msg, Boolean(isErr)),
      onToggleChange: (enabled) => {
        this._pausedSyncedScope = null;
        if (!enabled) this._clearPausedCompactionState(this.hud?.turns || null, this.hud?.sprintController || null);
        else if (this.hud?.turns) this.evaluateDomTurns(this.hud.turns, this.hud?.sprintController || null);
        this.hud?.refreshFromDom?.();
      },
    });
    this._savedSnapshots = this.storageUi.savedSnapshots;
    this.els = this.storageUi.els;
    this.storageUi.loadPersistedState(({ enabled, snapshots }) => {
      this._hydrateScopeFromSnapshot(this._scopePath, snapshots?.[this._scopePath] || null);
      if (!enabled) this._clearPausedCompactionState(this.hud?.turns || null, this.hud?.sprintController || null);
    });
  }

  /** Returns Shadow-DOM CSS rules for the KV Guard toggle, dual-metric KV rail tones, and rescue banner. */
  static getStyles() {
    return KvGuardStorageAndUiHelper.getStyles();
  }

  /** Reconstructs pin-verified expectedChallenge metadata from the tail-anchored outbound prompt stamp. */
  static extractExpectedChallengeFromPrompt(promptText = "", ledger = null) {
    const m = String(promptText || "").replace(/\r\n?/g, "\n").trimEnd().match(TAIL_OUTBOUND_CHALLENGE_RE);
    if (!m) return null;
    const turnIndex = Math.max(1, Math.trunc(Number(m[1]) || 1));
    const pin = String(m[2] || "").toLowerCase();
    const memSpec = ledger?.outboundChallengesByTurn?.get?.(turnIndex) || null;
    if (memSpec && String(memSpec.pin || "").toLowerCase() === pin && Array.isArray(memSpec.challenges) && memSpec.challenges.length > 0) {
      return memSpec;
    }
    const ackSpec = String(m[3] || "").trim();
    if (!ackSpec || !ledger) return { turnIndex, pin, armed: false, challenges: [] };
    const challenges = [];
    const keyRe = /\b((?:T1|F\d+)#\d+|T\d+)\s*=/gi;
    let km = null;
    while ((km = keyRe.exec(ackSpec)) !== null) {
      const resolved = CompactionGuardController._resolveKeySecret(km[1].toUpperCase(), ledger);
      if (resolved) challenges.push(resolved);
    }
    return { turnIndex, pin, armed: challenges.length > 0, challenges };
  }

  /** Returns true when KV Guard outbound stamping and compaction verification are enabled. */
  isKvGuardEnabled() {
    return this.storageUi.isEnabled();
  }

  /** Toggles KV Guard between ON and PAUSED in 1 click (or sets explicit boolean when passed). */
  async toggleKvGuardEnabled(explicitEnabled = undefined) {
    return explicitEnabled === undefined
      ? await this.storageUi.toggleEnabled()
      : await this.storageUi.setEnabled(Boolean(explicitEnabled), true);
  }

  /** Synchronizes active chat scope and migrates root /app pads onto newly promoted /app/{id} URLs. */
  syncPathScope(nextScope = null) {
    const normNext = this._normalizeScope(nextScope || this.getPathScope());
    if (normNext === this._scopePath) return this._getActiveLedger();
    const prev = this._scopePath;
    this._scopePath = normNext;
    const prevBase = prev.replace(/\/+$/, "") || "/app";
    const isRootPromotion = ROOT_APP_SCOPE_RE.test(prevBase) && normNext.startsWith(`${prevBase}/`);
    if (isRootPromotion && this._ledgersByScope.has(prev) && !this._ledgersByScope.has(normNext)) {
      const migrated = this._ledgersByScope.get(prev);
      this._ledgersByScope.delete(prev);
      this.storageUi.deleteScopeSnapshot(prev);
      if (this._ignoredCompactedTurnByScope.has(prev)) {
        this._ignoredCompactedTurnByScope.set(normNext, this._ignoredCompactedTurnByScope.get(prev));
        this._ignoredCompactedTurnByScope.delete(prev);
      }
      migrated.chatScope = this._scopeSlug(normNext);
      if (migrated.turn1Pad) {
        migrated.turn1Pad.chatId = migrated.chatScope;
        this._rememberCandidateTurn1Pad(normNext, migrated.turn1Pad);
      }
      this._ledgersByScope.set(normNext, migrated);
      this._persistLedger(normNext, migrated);
    } else if (!isRootPromotion) {
      this._dismissedCompactedTurn = null;
      this._syncedCompactedTurn = null;
      this._lastSummary = this._emptySummary();
    }
    return this._getActiveLedger();
  }

  /** Returns the next unused monotonic F{n} file-pad identifier for read and probe pack callers. */
  nextFilePadId(targetLedger = null) {
    const ledger = targetLedger || this._getActiveLedger();
    return KvGuardStorageAndUiHelper.computeNextFilePadId(ledger);
  }

  /** Registers file_pad metadata or [WMC-FILE-PAD] trailers, rewriting duplicate F{n} IDs when fileName differs. */
  ingestFileSpecs(fileSpecs = [], targetLedger = null) {
    const ledger = targetLedger || this._getActiveLedger();
    if (!Array.isArray(fileSpecs)) return 0;
    let added = 0;
    for (const spec of fileSpecs) {
      const res = KvGuardStorageAndUiHelper.rewriteAndRegisterFileSpec(ledger, spec);
      if (res.added || res.rewritten) added++;
    }
    if (added > 0 && ledger === this._getActiveLedger()) this._persistLedger(this._scopePath, ledger);
    return added;
  }

  /** Stamps an outbound user prompt idempotently with Turn-1/anchor_turn=k pad or WMC-KV challenge. */
  stampOutboundText(promptText = "", opts = {}) {
    const raw = String(promptText || "");
    if (!this.isKvGuardEnabled() && !opts.forceWhenPaused) {
      return { promptText: raw, stamped: false, paused: true, turnIndex: 1, padLine: null, pin: null, challenge: null };
    }
    if (!opts.freshTab) this.syncPathScope(opts.scopePath || null);
    const activeScope = opts.scopePath ? this._normalizeScope(opts.scopePath) : this._scopePath;
    const ledger = opts.ledger || this._getActiveLedger();
    if (!opts.freshTab) this._ingestRegistryPads(ledger);
    if (Array.isArray(opts.fileSpecs)) this.ingestFileSpecs(opts.fileSpecs, ledger);

    const domTurns = Array.isArray(opts.turns) ? opts.turns : Array.isArray(this.hud?.turns) ? this.hud.turns : [];
    const hasExplicitTurn = Number.isFinite(Number(opts.turnIndex)) && Math.trunc(Number(opts.turnIndex)) >= 1;
    const isColdNonRoot = !opts.freshTab && !hasExplicitTurn && domTurns.length === 0 && !ROOT_APP_SCOPE_RE.test(activeScope);
    if (isColdNonRoot && (Number(ledger.maxKnownTurn) || 0) === 0 && !ledger.turn1Pad && ledger.turnPins.size === 0) {
      return { promptText: raw, stamped: false, reloadGuard: true, turnIndex: 1, padLine: null, pin: null, challenge: null };
    }
    if (domTurns.length > 0 && !opts.freshTab) {
      this._selfHealTurn1PadFromDom(domTurns, ledger, activeScope);
      KvGuardStorageAndUiHelper.rehydrateTurnsToleratingDupF1(ledger, domTurns);
      this._syncMaxKnownTurnFromDom(domTurns, ledger);
      this._reconcileUnsentTurn1Pad(domTurns, ledger, activeScope);
    }

    const nextTurn = Math.max(domTurns.length, Number(ledger.maxKnownTurn) || 0) + 1;
    const turnIndex = opts.freshTab ? 1 : hasExplicitTurn ? Math.trunc(Number(opts.turnIndex)) : nextTurn;
    if (turnIndex > 1 && !opts.freshTab && !opts.bootstrapLatePad && !ledger.turn1Pad && ledger.filePads.length === 0 && ledger.turnPins.size === 0) {
      return { promptText: raw, stamped: false, turnIndex, padLine: null, pin: null, challenge: null };
    }
    const chatScope = opts.scopePath ? this._scopeSlug(opts.scopePath) : opts.freshTab && opts.ledger ? ledger.chatScope : this._scopeSlug(activeScope);
    const res = ledger.stampOutboundPrompt(raw, turnIndex, { chatScope, bootstrapPad: Boolean(opts.bootstrapLatePad) });
    if (ledger.turn1Pad && !opts.freshTab) this._rememberCandidateTurn1Pad(activeScope, ledger.turn1Pad);
    if (res.stamped && !opts.freshTab) this._persistLedger(activeScope, ledger);
    return res;
  }

  /** Synchronously stamps Gemini's Quill composer DOM right before manual Enter, click, or replay send. */
  stampComposerDomSync(doc = this.doc, opts = {}) {
    if (!this.isKvGuardEnabled() && !opts.forceWhenPaused) {
      const ed = ComposerDomStamper.findComposerEditor(doc || this.doc);
      if (ed && typeof ed.children === "object") ComposerDomStamper.removeTrailingKvNodes(ed);
      const text = ComposerDomStamper.serializeEditorMarkdown(ed);
      return { stamped: false, paused: true, promptText: opts.stripGearTag ? GemxConfig.stripLeadingGearTag(text) : text };
    }
    return ComposerDomStamper.stampComposerDomSync(doc || this.doc, {
      ...opts,
      stampTextFn: (cleanedText, passOpts) => this.stampOutboundText(cleanedText, passOpts),
    });
  }

  /** Wraps an MV3 runtimeMessenger function synchronously to stamp automated stage, attach, and handoff prompts. */
  wrapRuntimeMessenger(rawMessenger) {
    if (typeof rawMessenger !== "function" || rawMessenger._wmcKvWrapped) return rawMessenger;
    const wrapped = (msg) => {
      if (!msg || typeof msg !== "object" || !this.isKvGuardEnabled()) return rawMessenger(msg);
      const isStage = msg.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB;
      const isHandoff = msg.type === GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF;
      const isAttach = isHandoff || msg.type === GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW;
      if (!isStage && !isAttach) return rawMessenger(msg);
      const isNewTab = isAttach && (isHandoff || msg.target !== "current");
      const targetLedger = isNewTab ? new KvPossessionLedger({ chatScope: "handoff", cryptoApi: this.cryptoApi }) : undefined;
      if (Array.isArray(msg.fileSpecs)) this.ingestFileSpecs(msg.fileSpecs, targetLedger);
      const shouldStamp = isStage ? msg.shouldSend !== false : isNewTab || msg.shouldSend === true;
      if (!shouldStamp || typeof msg.prompt !== "string" || !msg.prompt.trim()) return rawMessenger(msg);
      const stamped = this.stampOutboundText(msg.prompt, {
        ledger: targetLedger, freshTab: isNewTab, turnIndex: isNewTab ? 1 : undefined, fileSpecs: msg.fileSpecs,
      });
      const nextMsg = { ...msg, prompt: stamped.promptText };
      if (isAttach && nextMsg.seedSprintState && typeof nextMsg.seedSprintState === "object") {
        nextMsg.seedSprintState = { ...nextMsg.seedSprintState, handoffPrompt: stamped.promptText, seedPrompt: stamped.promptText };
      }
      return rawMessenger(nextMsg);
    };
    wrapped._wmcKvWrapped = true;
    return wrapped;
  }

  /** Binds SprintController so PAUSED_COMPACTED halts stick and outbound/refresh hooks stay unified. */
  bindSprintController(sprintController) {
    if (!sprintController || sprintController._wmcCompactionBound) return sprintController;
    sprintController._wmcCompactionBound = true;
    this._boundSprintController = sprintController;
    sprintController.compactionGuard = this;
    if (sprintController.runtimeMessenger) {
      sprintController.runtimeMessenger = this.wrapRuntimeMessenger(sprintController.runtimeMessenger);
    }
    const origSetStatus = sprintController._setStatus?.bind(sprintController);
    if (typeof origSetStatus === "function") {
      sprintController._setStatus = (nextStatus, detail = "") => {
        const S = SprintController.STATUS;
        if (sprintController.state?.compactionHalt && nextStatus === S.PAUSED_CONTEXT_GATE) {
          return origSetStatus(S.PAUSED_COMPACTED, sprintController.state.compactionHalt.reason || detail);
        }
        if ([S.IDLE, S.STOPPED, S.RUNNING, S.DISCOVERING].includes(nextStatus) && sprintController.state) {
          sprintController.state.compactionHalt = null;
        }
        return origSetStatus(nextStatus, detail);
      };
    }
    const origRefresh = sprintController.onRefreshDom;
    sprintController.onRefreshDom = (...args) => {
      const out = typeof origRefresh === "function" ? origRefresh(...args) : undefined;
      if (!this.hud && typeof sprintController.getTurns === "function") {
        this.evaluateDomTurns(sprintController.getTurns() || [], sprintController);
      }
      return out;
    };
    return sprintController;
  }

  /** Rehydrates ledger from DOM turns and enforces the Two-Signal Red Rule on settled responses. */
  evaluateDomTurns(turns = [], explicitSprintCtrl = null) {
    this.syncPathScope();
    const ledger = this._getActiveLedger();
    const safeTurns = Array.isArray(turns) ? turns : [];
    if (!this.isKvGuardEnabled()) return this._clearPausedCompactionState(safeTurns, explicitSprintCtrl);
    if (safeTurns.length === 0 && !ROOT_APP_SCOPE_RE.test(this._scopePath)) {
      this._lastSummary = {
        ...this._lastSummary,
        turnCount: Math.max(Number(this._lastSummary.turnCount) || 0, Number(ledger.maxKnownTurn) || 0),
        hasTurn1Pad: Boolean(ledger.turn1Pad),
      };
      this.syncHudBanner();
      return this._lastSummary;
    }

    this._ingestRegistryPads(ledger);
    this._selfHealTurn1PadFromDom(safeTurns, ledger, this._scopePath);
    KvGuardStorageAndUiHelper.rehydrateTurnsToleratingDupF1(ledger, safeTurns);
    this._syncMaxKnownTurnFromDom(safeTurns, ledger);
    this._reconcileUnsentTurn1Pad(safeTurns, ledger, this._scopePath);
    if (ledger.turn1Pad) this._rememberCandidateTurn1Pad(this._scopePath, ledger.turn1Pad);

    const acc = { verifiedTurn: null, proofMissingAtTurn: null, compactedVerdict: null, compactedAtTurn: null, latestCompactedTurn: null };
    for (let i = 0; i < safeTurns.length; i++) this._evaluateSingleSettledTurn(safeTurns[i], i, ledger, acc);
    if (safeTurns.length > 0) this._persistLedger(this._scopePath, ledger);

    const summary = this._buildSummarySnapshot(Math.max(safeTurns.length, Number(ledger.maxKnownTurn) || 0), ledger, acc);
    this._lastSummary = summary;
    const ctrl = explicitSprintCtrl || this.hud?.sprintController || this._boundSprintController || null;
    if (summary.compacted) {
      if (this._dismissedCompactedTurn !== null && (acc.latestCompactedTurn || acc.compactedAtTurn) > this._dismissedCompactedTurn) {
        this._dismissedCompactedTurn = null;
      }
      this._haltSprintIfNeeded(ctrl, summary);
    } else {
      this._dismissedCompactedTurn = null;
    }
    this._syncCompactionToBridgeOnce(summary);
    this.syncHudBanner();
    return summary;
  }

  /** Updates the GemX Top Rail KV badge with compact token count + band color when paused, or dual-metric KV state. */
  applyDualKvBadge(bandEl, ledger = null) {
    if (!this.isKvGuardEnabled()) {
      this.storageUi.renderBadgeAndBanner(null, ledger, this._lastSummary, this._dismissedCompactedTurn);
      if (!bandEl || !ledger) return;
      const effBand = ledger.band || "GREEN";
      const tokLbl = GemxConfig.formatCompactTokens(ledger.effectiveContextTokens);
      bandEl.className = `gemx-band ${effBand}`;
      bandEl.textContent = `${tokLbl} tok`;
      return;
    }
    this.storageUi.renderBadgeAndBanner(bandEl, ledger, this._lastSummary, this._dismissedCompactedTurn);
  }

  /** Mounts Shadow-DOM CSS, Top-Rail KV Guard switch, and crimson compaction rescue banner. */
  mountUi(shadowRoot, toastHost, beforeEl = null) {
    if (!shadowRoot || !toastHost || !this.doc) return;
    const onRescue = () => this.rescueUncompactedDomAndHandoff().catch((e) => this.hud?.showNotice?.(`DOM Rescue failed: ${e?.message || String(e)}`, true));
    const onIgnore = () => this._ignoreAndResumeCompactedTurn();
    const onDismiss = (bannerEl) => {
      this._dismissedCompactedTurn = Math.max(Number(this._lastSummary.latestCompactedTurn) || 0, Number(this._lastSummary.compactedAtTurn) || 0) || -1;
      bannerEl.classList.remove("visible");
    };
    this.els = this.storageUi.mountUi({
      shadowRoot, toastHost, beforeEl, railEl: this.hud?.els?.rail || null, railBeforeEl: this.hud?.els?.btnToc || null, onRescue, onIgnore, onDismiss,
    });
    if (this.hud?.sprintRenderer) this.hud.sprintRenderer.compactionGuard = this;
    const rendererCls = this.hud?.sprintRenderer?.constructor;
    if (rendererCls && typeof rendererCls.describeStatus === "function" && !rendererCls._wmcKvWrapped) {
      const origDesc = rendererCls.describeStatus.bind(rendererCls);
      rendererCls.describeStatus = (st) => (st === "PAUSED_COMPACTED" ? { label: "COMPACTED", icon: "🚨", tone: "err" } : origDesc(st));
      rendererCls._wmcKvWrapped = true;
    }
  }

  /** Synchronizes visibility and evicted-anchor message on the crimson HUD compaction banner. */
  syncHudBanner(ledger = null) {
    this.storageUi.renderBadgeAndBanner(null, ledger, this._lastSummary, this._dismissedCompactedTurn);
  }

  /** Harvests intact browser DOM Turns 1..t-1 (quarantining Turn t) and stages a clean-room ATTACH tab. */
  async rescueUncompactedDomAndHandoff(opts = {}) {
    return await CompactionDomRescuer.rescueAndHandoff(this, opts);
  }

  static _resolveKeySecret(normKey, ledger) {
    const mT1 = normKey.match(/^T1#0*(\d+)$/);
    if (mT1) {
      const slot = Number(mT1[1]), hex = ledger.turn1Pad?.slots?.[slot] || null;
      return hex ? { key: `T1#${slot}`, expectedHex: hex, kind: "TURN1_PAD", slot, label: `Turn-1 Pad (T1#${slot})` } : null;
    }
    const mFile = normKey.match(/^(F\d+)#0*(\d+)$/);
    if (mFile) {
      const fid = mFile[1], slot = Number(mFile[2]);
      const fp = (ledger.filePads || []).find((p) => p.fileId === fid);
      const hex = fp?.slots?.[slot] || null;
      const altExpectedHexes = Array.isArray(fp?.legacyVariants)
        ? fp.legacyVariants.map((v) => v.slots?.[slot]).filter((h) => Boolean(h) && h !== hex)
        : [];
      return hex ? { key: `${fid}#${slot}`, expectedHex: hex, altExpectedHexes, kind: "FILE_EOF_PAD", fileId: fid, slot, label: `File Pack EOF (${fid}#${slot} ${fp.fileName})` } : null;
    }
    const mTurn = normKey.match(/^T0*(\d+)$/);
    if (mTurn) {
      const t = Number(mTurn[1]), hex = ledger.turnPins?.get?.(t) || null;
      return hex ? { key: `T${t}`, expectedHex: hex, kind: "MID_TURN_PIN", turnNumber: t, label: `Mid-Chat Turn #${t} (T${t})` } : null;
    }
    return null;
  }

  _evaluateSingleSettledTurn(turn, idx, ledger, acc) {
    if (!turn || turn.isStreaming) return;
    const fullText = String(turn.rawVisibleText || turn.proseOnlyText || "");
    if (this._isEmptyAbortedOrErrorTurn(turn, fullText)) {
      if (turn.telemetry?.compacted) turn.telemetry = { ...turn.telemetry, compacted: false };
      turn._kvFlaggedCompacted = false;
      turn.kvVerification = null;
      return;
    }
    const expected = CompactionGuardController.extractExpectedChallengeFromPrompt(turn.promptText || "", ledger);
    const turnNo = Number(expected?.turnIndex) || Number(turn.turnNumber) || idx + 1;
    const verdict = this._verifyTurnKvResponse(turn, expected, ledger);
    const ignoredTurn = this._getIgnoredCompactedTurn(this._scopePath);
    if (verdict.compacted && ignoredTurn > 0 && turnNo <= ignoredTurn) {
      if (turn.telemetry?.compacted && turn._kvFlaggedCompacted) turn.telemetry = { ...turn.telemetry, compacted: false };
      turn._kvFlaggedCompacted = false;
      turn.kvVerification = { ...verdict, compacted: false, ignored: true, status: "IGNORED_OVERRIDE" };
      return;
    }
    if (verdict.compacted) {
      turn.kvVerification = verdict;
      turn.telemetry = { ...(turn.telemetry || {}), compacted: true };
      turn._kvFlaggedCompacted = true;
      if (!acc.compactedVerdict) { acc.compactedVerdict = verdict; acc.compactedAtTurn = turnNo; }
      acc.latestCompactedTurn = turnNo;
      return;
    }
    if (turn.telemetry?.compacted && turn._kvFlaggedCompacted) turn.telemetry = { ...turn.telemetry, compacted: false };
    turn._kvFlaggedCompacted = false;
    if (verdict.status === KvPossessionLedger.STATUS.VERIFIED) {
      turn.kvVerification = verdict;
      acc.verifiedTurn = Math.max(acc.verifiedTurn || 0, turnNo);
      if (expected?.challenges?.some((c) => c.kind === "TURN1_PAD") && ledger.turn1Pad) ledger.turn1Pad.cryptographicallyVerified = true;
    } else if (verdict.proofMissing) {
      turn.kvVerification = { ...verdict, proofMissing: false, rawProofMissing: true };
      acc.proofMissingAtTurn = turnNo;
    } else {
      turn.kvVerification = verdict;
    }
  }

  _isEmptyAbortedOrErrorTurn(turn, fullText = "") {
    if (!Boolean(turn.responseEl || fullText.trim())) return true;
    if (turn.aborted || turn.isAborted || turn.explicitError || turn.hasExplicitError || turn.streamError || turn.hasUnclosedFence) return true;
    const fv = turn.failureVerdict;
    return fv?.isFailed ? /explicit_error|empty|abort|unclosed/i.test(String(fv.reason || fv.kind || "")) : !fullText.trim();
  }

  _verifyTurnKvResponse(turn, expected, ledger) {
    const fullText = String(turn.rawVisibleText || turn.proseOnlyText || "");
    const prose = String(turn.proseOnlyText || fullText);
    const tolerateLegacy = (v) => {
      if (!v?.compacted || v.reason !== "CHALLENGE_MISMATCH" || !Array.isArray(v.evictedAnchors) || v.evictedAnchors.length === 0) return v;
      const allLegacyOk = v.evictedAnchors.every((a) => {
        if (a.kind !== "FILE_EOF_PAD" || !a.actualHex) return false;
        const fp = (ledger.filePads || []).find((p) => p.fileId === a.fileId);
        return (Array.isArray(a.altExpectedHexes) && a.altExpectedHexes.includes(a.actualHex)) ||
          Boolean(fp?.legacyVariants?.some((lv) => lv.slots?.[a.slot] === a.actualHex));
      });
      return allLegacyOk ? { ...v, status: KvPossessionLedger.STATUS.VERIFIED, ok: true, compacted: false, reason: "LEGACY_DUP_FPAD_VERIFIED", evictedAnchors: [], summary: "" } : v;
    };
    const primary = tolerateLegacy(ledger.verifyAssistantResponse(prose, expected));
    if (!primary.proofMissing || !fullText.trim()) return primary;
    if (fullText !== prose) {
      const strippedFull = tolerateLegacy(ledger.verifyAssistantResponse(fullText, expected));
      if (!strippedFull.proofMissing) return strippedFull;
    }
    const ackRe = /(?:^|\n)[ \t]*\[KV-ACK:\s*([^\r\n\]]*)\][ \t]*(?=\n|$)/gi;
    let m = null, fencedCompacted = null;
    const hasCaptureBlocks = Array.isArray(turn.captureBlocks) && turn.captureBlocks.length > 0;
    while ((m = ackRe.exec(fullText)) !== null) {
      const body = String(m[1] || "").trim();
      if (!body || /[\${'"`\\]/.test(body)) continue;
      const cand = tolerateLegacy(ledger.verifyAssistantResponse(`[KV-ACK: ${body}]`, expected));
      if (cand.status === KvPossessionLedger.STATUS.VERIFIED) return cand;
      if (cand.compacted && !hasCaptureBlocks) fencedCompacted = cand;
    }
    return fencedCompacted || primary;
  }

  _rememberCandidateTurn1Pad(scopeKey, t1) {
    if (!scopeKey || !t1 || !t1.slots) return;
    this._candidateTurn1Pads.set(scopeKey, {
      chatId: t1.chatId, anchorTurn: Number(t1.anchorTurn) || 1, slotCount: t1.slotCount,
      slots: { ...t1.slots }, challengedSlots: new Set(t1.challengedSlots || []),
      padLine: t1.padLine, cryptographicallyVerified: Boolean(t1.cryptographicallyVerified),
    });
  }

  _selfHealTurn1PadFromDom(domTurns, ledger, scopeKey) {
    const cand = ledger.turn1Pad || this._candidateTurn1Pads.get(scopeKey) || null;
    if (!cand || !cand.slots || !Array.isArray(domTurns)) return false;
    for (const turn of domTurns) {
      if (!turn || turn.isStreaming) continue;
      const asst = KvPossessionLedger.stripFencedCodeBlocks(String(turn.proseOnlyText || turn.rawVisibleText || ""));
      const t1PairRe = /\bT1#0*(\d+)\s*=\s*([0-9a-fA-F]{4,16})\b/gi;
      let m = null;
      while ((m = t1PairRe.exec(asst)) !== null) {
        const slot = Number(m[1]);
        if (cand.slots[slot] && cand.slots[slot] === m[2].toLowerCase()) {
          if (!ledger.turn1Pad) {
            ledger.turn1Pad = { ...cand, slots: { ...cand.slots }, challengedSlots: new Set(cand.challengedSlots || []) };
          }
          ledger.turn1Pad.challengedSlots.add(slot);
          ledger.turn1Pad.cryptographicallyVerified = true;
          return true;
        }
      }
    }
    return false;
  }

  _syncMaxKnownTurnFromDom(domTurns, ledger) {
    if (!Array.isArray(domTurns) || domTurns.length === 0) return;
    let maxTurn = Math.max(domTurns.length, Number(ledger.maxKnownTurn) || 0);
    for (let i = 0; i < domTurns.length; i++) {
      const m = String(domTurns[i]?.promptText ?? domTurns[i]?.userText ?? "")
        .replace(/\r\n?/g, "\n").trimEnd().match(TAIL_OUTBOUND_CHALLENGE_RE);
      if (m) maxTurn = Math.max(maxTurn, Math.max(1, Math.trunc(Number(m[1]) || 1)) + (domTurns.length - 1 - i));
    }
    ledger.maxKnownTurn = maxTurn;
  }

  _reconcileUnsentTurn1Pad(domTurns, ledger, scopeKey) {
    if (!ledger?.turn1Pad || !Array.isArray(domTurns) || domTurns.length === 0) return;
    if (ledger.turn1Pad.cryptographicallyVerified || (Number(ledger.turn1Pad.anchorTurn) || 1) > 1) return;
    if ((Number(ledger.maxKnownTurn) || 0) > domTurns.length) return;
    const first = domTurns[0], pTxt = String(first?.promptText ?? first?.userText ?? "").trim();
    if ((Number(first?.turnNumber) || 1) !== 1 || pTxt.length === 0 || first?.isStreaming) return;
    const tailMatch = pTxt.replace(/\r\n?/g, "\n").trimEnd().match(TAIL_OUTBOUND_CHALLENGE_RE);
    if (tailMatch && Math.trunc(Number(tailMatch[1]) || 1) > 1) return;
    const corpus = [pTxt, ...(Array.isArray(first?.attachedTexts) ? first.attachedTexts : [])].join("\n");
    if (!/\[WMC-KV-PAD\b/i.test(corpus) && !tailMatch) {
      this._rememberCandidateTurn1Pad(scopeKey, ledger.turn1Pad);
      ledger.turn1Pad = null;
      ledger.turnPins.delete(1);
      this._persistLedger(scopeKey, ledger, { explicitTurn1Prune: true });
    }
  }

  _normalizeScope(rawPath) {
    return String(rawPath || "/app").split("?")[0].split("#")[0].trim() || "/app";
  }

  _scopeSlug(scopePath) {
    return String(scopePath || "chat").replace(/^(?:\/u\/\d+)?\/app\/?/i, "").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 36) || "root_app";
  }

  _emptySummary() {
    return {
      compacted: false, compactedAtTurn: null, latestCompactedTurn: null, verifiedTurn: null,
      proofMissingAtTurn: null, kvVerifiedState: "UNVERIFIED", turnCount: 0, turnBand: "GREEN",
      turnAmberGateReached: false, turnRedGateReached: false, evictedSummary: "", verdict: null,
    };
  }

  _hydrateScopeFromSnapshot(scopeKey, snap) {
    if (!scopeKey || KvGuardStorageAndUiHelper.isRootScopeKey(scopeKey) || !snap || typeof snap !== "object") return;
    if (Number(snap.ignoredCompactionTurn) > 0) this._ignoredCompactedTurnByScope.set(scopeKey, Math.trunc(Number(snap.ignoredCompactionTurn)));
    if (snap.turn1Pad) this._rememberCandidateTurn1Pad(scopeKey, snap.turn1Pad);
    if (!this._ledgersByScope.has(scopeKey)) {
      const hydrated = KvPossessionLedger.fromJSON(snap, { cryptoApi: this.cryptoApi });
      if (hydrated.turn1Pad && snap.turn1Pad?.cryptographicallyVerified) hydrated.turn1Pad.cryptographicallyVerified = true;
      this._ledgersByScope.set(scopeKey, hydrated);
    }
  }

  _getActiveLedger() {
    let ledger = this._ledgersByScope.get(this._scopePath);
    if (!ledger) {
      const saved = this.storageUi.getScopeSnapshot(this._scopePath);
      if (Number(saved?.ignoredCompactionTurn) > 0) this._ignoredCompactedTurnByScope.set(this._scopePath, Math.trunc(Number(saved.ignoredCompactionTurn)));
      if (saved?.turn1Pad) this._rememberCandidateTurn1Pad(this._scopePath, saved.turn1Pad);
      ledger = saved
        ? KvPossessionLedger.fromJSON(saved, { cryptoApi: this.cryptoApi })
        : new KvPossessionLedger({ chatScope: this._scopeSlug(this._scopePath), cryptoApi: this.cryptoApi });
      if (ledger.turn1Pad && saved?.turn1Pad?.cryptographicallyVerified) ledger.turn1Pad.cryptographicallyVerified = true;
      this._ledgersByScope.set(this._scopePath, ledger);
    }
    return ledger;
  }

  _persistLedger(scopeKey, ledger, extra = {}) {
    if (!scopeKey || !ledger || KvGuardStorageAndUiHelper.isRootScopeKey(scopeKey)) return;
    const json = ledger.toJSON();
    if (json.turn1Pad && ledger.turn1Pad?.cryptographicallyVerified) json.turn1Pad.cryptographicallyVerified = true;
    const ign = this._getIgnoredCompactedTurn(scopeKey);
    this.storageUi.saveScopeSnapshot(scopeKey, { ...json, ...(ign > 0 ? { ignoredCompactionTurn: ign } : {}), ...extra });
  }

  _getIgnoredCompactedTurn(scopeKey = this._scopePath) {
    const mem = Number(this._ignoredCompactedTurnByScope.get(scopeKey)) || 0;
    const snap = Number(this.storageUi.getScopeSnapshot(scopeKey)?.ignoredCompactionTurn) || 0;
    return Math.max(mem, snap);
  }

  _ignoreAndResumeCompactedTurn(explicitSprintCtrl = null) {
    const ctrl = explicitSprintCtrl || this.hud?.sprintController || this._boundSprintController || null;
    const ledger = this._getActiveLedger();
    const haltTurn = Math.max(Number(this._lastSummary.latestCompactedTurn) || 0, Number(this._lastSummary.compactedAtTurn) || 0, Number(ledger.maxKnownTurn) || 0, 1);
    this._ignoredCompactedTurnByScope.set(this._scopePath, Math.max(this._getIgnoredCompactedTurn(this._scopePath), haltTurn));
    this._persistLedger(this._scopePath, ledger, { ignoredCompactionTurn: haltTurn });
    const safeTurns = Array.isArray(this.hud?.turns) ? this.hud.turns : Array.isArray(ctrl?.getTurns?.()) ? ctrl.getTurns() : [];
    for (let i = 0; i < safeTurns.length; i++) {
      const tr = safeTurns[i], tNo = Number(tr?.turnNumber) || i + 1;
      if (tr?._kvFlaggedCompacted && tNo <= haltTurn) {
        if (tr.telemetry?.compacted) tr.telemetry = { ...tr.telemetry, compacted: false };
        tr._kvFlaggedCompacted = false;
        tr.kvVerification = { ...(tr.kvVerification || {}), compacted: false, ignored: true, status: "IGNORED_OVERRIDE" };
      }
    }
    this._dismissedCompactedTurn = haltTurn;
    this.els?.banner?.classList?.remove?.("visible");
    const prevVt = this._lastSummary.verifiedTurn || null;
    this._lastSummary = { ...this._emptySummary(), turnCount: Math.max(safeTurns.length, Number(ledger.maxKnownTurn) || 0), verifiedTurn: prevVt, kvVerifiedState: prevVt ? "VERIFIED" : "UNVERIFIED", hasTurn1Pad: Boolean(ledger.turn1Pad) };
    if (typeof this.bridge?.sessionSync === "function" && this._syncedCompactedTurn !== null) {
      this._syncedCompactedTurn = null;
      this.bridge.sessionSync({ compacted: false, compacted_at_turn: null, chat_scope: this._scopePath }).catch(() => {});
    }
    if (ctrl?.state) {
      ctrl.state.compactionHalt = null;
      if (ctrl.state.status === SprintController.STATUS.PAUSED_COMPACTED) {
        if (typeof ctrl._setStatus === "function") ctrl._setStatus(SprintController.STATUS.PAUSED, `Ignored compaction alert @ Turn #${haltTurn}; resuming.`);
        else ctrl.state.status = SprintController.STATUS.PAUSED;
        ctrl._persistState?.();
        if (typeof ctrl.resumeSprint === "function") Promise.resolve(ctrl.resumeSprint()).catch(() => {});
      }
    }
    this.syncHudBanner();
    this.hud?.showNotice?.(`⏭ Ignored compaction alert for Turn #${haltTurn} and resumed sprint.`, false);
    this.hud?.refreshFromDom?.();
    return { ok: true, ignoredTurn: haltTurn };
  }

  _ingestRegistryPads(ledger) {
    const reg = this.injector?.uploadedRegistry;
    if (!reg) return;
    const entries = reg instanceof Map ? Array.from(reg.values()) : Array.isArray(reg.uploadEvents) ? reg.uploadEvents : [];
    this.ingestFileSpecs(entries, ledger);
  }

  _buildSummarySnapshot(turnCount, ledger, acc) {
    const { verifiedTurn, proofMissingAtTurn, compactedVerdict, compactedAtTurn, latestCompactedTurn } = acc;
    const turnBand = KvPossessionLedger.classifyTurnBand(turnCount);
    const turnRedGateReached = turnBand === "RED";
    if (compactedVerdict) {
      return {
        compacted: true, compactedAtTurn, latestCompactedTurn: latestCompactedTurn || compactedAtTurn,
        verifiedTurn, lastVerifiedTurn: verifiedTurn, proofMissingAtTurn, kvVerifiedState: "COMPACTED",
        turnCount, turnBand: "RED", turnAmberGateReached: false, turnRedGateReached,
        evictedSummary: compactedVerdict.summary || "KV Anchor Evicted", verdict: compactedVerdict,
      };
    }
    const latestProofMissing = Boolean(proofMissingAtTurn && (!verifiedTurn || proofMissingAtTurn > verifiedTurn));
    const activeVerifiedTurn = latestProofMissing ? null : verifiedTurn;
    const kvVerifiedState = activeVerifiedTurn ? "VERIFIED" : turnCount >= 10 ? "HIGH_TURN_RISK" : "UNVERIFIED";
    return {
      compacted: false, compactedAtTurn: null, latestCompactedTurn: null,
      verifiedTurn: activeVerifiedTurn, lastVerifiedTurn: verifiedTurn, proofMissingAtTurn, kvVerifiedState,
      turnCount, turnBand, turnAmberGateReached: turnBand === "YELLOW", turnRedGateReached,
      hasTurn1Pad: Boolean(ledger.turn1Pad), evictedSummary: "", verdict: null,
    };
  }

  _haltSprintIfNeeded(ctrl, summary) {
    if (!ctrl || typeof ctrl.hasPlanOrSeed !== "function" || !ctrl.hasPlanOrSeed()) return;
    const st = String(ctrl.state?.status || "");
    if (["PAUSED_COMPACTED", "COMPLETED", "STOPPED", "HANDOFF_DONE"].includes(st)) return;
    this._dismissedCompactedTurn = null;
    const reason = `🚨 PAUSED_COMPACTED @ Turn #${summary.compactedAtTurn}: ${summary.evictedSummary}. Click Rescue & Handoff.`;
    if (typeof ctrl.pauseForCompaction === "function") ctrl.pauseForCompaction(reason, { ...summary, reason });
    else if (typeof ctrl.pauseSprint === "function") ctrl.pauseSprint(reason);
    this.syncHudBanner();
  }

  _syncCompactionToBridgeOnce(summary) {
    if (!this.bridge || typeof this.bridge.sessionSync !== "function") return;
    if (!summary?.compacted) {
      if (this._syncedCompactedTurn === null) return;
      this._syncedCompactedTurn = null;
      this.bridge.sessionSync({ compacted: false, chat_scope: this._scopePath }).catch(() => {});
      return;
    }
    if (this._syncedCompactedTurn === summary.compactedAtTurn) return;
    this._syncedCompactedTurn = summary.compactedAtTurn;
    this.bridge.sessionSync({ compacted: true, compacted_at_turn: summary.compactedAtTurn, chat_scope: this._scopePath }).catch(() => {});
  }

  _clearPausedCompactionState(turns = null, explicitSprintCtrl = null) {
    const ctrl = explicitSprintCtrl || this.hud?.sprintController || this._boundSprintController || null;
    const rawTurns = Array.isArray(turns) ? turns : Array.isArray(this.hud?.turns) ? this.hud.turns : ctrl?.getTurns?.();
    const safeTurns = Array.isArray(rawTurns) ? rawTurns : [];
    for (const t of safeTurns) {
      if (t?._kvFlaggedCompacted) {
        if (t.telemetry?.compacted) t.telemetry = { ...t.telemetry, compacted: false };
        t._kvFlaggedCompacted = false;
        t.kvVerification = null;
      }
    }
    this._dismissedCompactedTurn = null;
    this._lastSummary = { ...this._emptySummary(), turnCount: safeTurns.length, kvVerifiedState: "PAUSED" };
    if (ctrl?.state) {
      ctrl.state.compactionHalt = null;
      if (ctrl.state.status === SprintController.STATUS.PAUSED_COMPACTED) {
        if (typeof ctrl._setStatus === "function") ctrl._setStatus(SprintController.STATUS.PAUSED, "KV Guard paused — click Resume to continue sprint.");
        else ctrl.state.status = SprintController.STATUS.PAUSED;
        ctrl._persistState?.();
      }
    }
    if (typeof this.bridge?.sessionSync === "function" && (this._syncedCompactedTurn !== null || this._pausedSyncedScope !== this._scopePath)) {
      this._syncedCompactedTurn = null;
      this._pausedSyncedScope = this._scopePath;
      this.bridge.sessionSync({ compacted: false, compacted_at_turn: null, chat_scope: this._scopePath }).catch(() => {});
    }
    this.syncHudBanner();
    return this._lastSummary;
  }

  _formatRescuePackName(opts = {}, chatId = "", shorthand = "") {
    return CompactionDomRescuer.formatRescuePackName(opts, chatId, shorthand, this._scopeSlug(opts?.scopePath || this._scopePath));
  }
}
