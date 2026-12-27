/** Capture-phase pre-send model/effort sync, Stop-button bypass, and hotkey guard. */

import { BlockDispositionTracker } from "./BlockDispositionTracker.js";
import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { ComposerEnterKeyGuard } from "./ComposerEnterKeyGuard.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";
import { InteractivePickerFailOpenPolicy } from "./InteractivePickerFailOpenPolicy.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";

const MODE_PICKER_INVALIDATION_SEL = [
    "bard-mode-switcher", 'button[aria-label*="mode picker" i]', '[data-test-id*="mode-menu" i]',
    '[data-test-id*="model-switcher" i]', "gem-menu", "gem-menu-item",
    '.cdk-overlay-container [role="menuitemradio"]'
].join(", ");

const SEND_BUTTON_INTERCEPT_SEL = [
    "button.send-button", 'button[aria-label*="Send message" i]', 'button[aria-label*="Send" i]',
    'button[mattooltip*="Send" i]'
].join(", ");

const STOP_LABEL_RE =
  /\b(?:stop(?:\s+(?:response|generating|generation|output|streaming))?|cancel\s+response)\b/i;
const SEND_LABEL_RE = /^\s*send(?:\s+(?:message|prompt))?\s*$/i;
const STOP_CLASS_RE = /^(?:stop|stop-button|stop-icon|stopping|stoppable)$/;
const STOP_TEST_ID_RE = /(?:^|[-_])stop(?:[-_]|$)/i;
const STOP_ICON_GLYPH_RE = /^(?:stop|stop_circle|stop_rounded|filled_stop)$/i;
const STOP_CHILD_SEL = [
    "mat-icon", "gem-icon", ".google-symbols", ".material-icons", "[fonticon]",
    "[data-mat-icon-name]", ".stop-icon", '[class*="stop-icon"]', '[data-test-id*="stop" i]',
    '[aria-label*="stop" i]'
].join(", ");

/** Coordinates pre-send slash-header model sync, effort verification, and hotkeys. */
export class PreSendThinkingGuard {
  static MODE_PICKER_INVALIDATION_SEL = MODE_PICKER_INVALIDATION_SEL;
  static SEND_BUTTON_INTERCEPT_SEL = SEND_BUTTON_INTERCEPT_SEL;

  /** Reads active Quill composer text while preserving serialized list Markdown. */
  static readComposerPromptText(doc) {
    const editor = ComposerDomStamper.findComposerEditor(doc);
    if (!editor) return "";
    if (editor.children && typeof editor.children.length === "number" && editor.children.length > 0) {
      return ComposerDomStamper.serializeEditorMarkdown(editor);
    }
    const raw = typeof editor.innerText === "string" ? editor.innerText : editor.textContent || "";
    return raw.replace(/[\u200b\u00a0]/g, " ").trim();
  }

  /** Returns true when a matched Send button is currently in Stop-response state. */
  static isStopResponseButton(btnEl, targetEl = null) {
    if (!btnEl || typeof btnEl !== "object") return false;
    const readAttr = (el, k) => String(el?.getAttribute?.(k) || "").trim();
    const getClasses = (el) =>
      String(readAttr(el, "class") || (typeof el?.className === "string" ? el.className : ""))
        .split(/\s+/)
        .filter(Boolean);
    const hasStopMeta = (el) => {
      const label = [readAttr(el, "aria-label"), readAttr(el, "mattooltip"), readAttr(el, "title")]
        .filter(Boolean)
        .join(" ");
      if (label && STOP_LABEL_RE.test(label)) return true;
      const dt = readAttr(el, "data-test-id");
      if (dt && STOP_TEST_ID_RE.test(dt)) return true;
      const iconName = readAttr(el, "fonticon") || readAttr(el, "data-mat-icon-name");
      if (iconName && STOP_ICON_GLYPH_RE.test(iconName)) return true;
      return getClasses(el).some((c) => STOP_CLASS_RE.test(c.toLowerCase()));
    };
    if (hasStopMeta(btnEl)) return true;
    for (let cur = targetEl; cur && cur !== btnEl; cur = cur.parentElement || cur.parentNode || null) {
      if (hasStopMeta(cur)) return true;
    }
    const btnLabel = readAttr(btnEl, "aria-label") || readAttr(btnEl, "mattooltip") || readAttr(btnEl, "title");
    if (btnLabel && SEND_LABEL_RE.test(btnLabel)) return false;
    if (typeof btnEl.querySelectorAll !== "function") return false;
    for (const ch of Array.from(btnEl.querySelectorAll(STOP_CHILD_SEL) || [])) {
      if (!ch || ch.hidden === true || ch.visible === false || ch.style?.display === "none") continue;
      if (typeof ch.getBoundingClientRect === "function" && ch !== targetEl) {
        const r = ch.getBoundingClientRect();
        if (r && r.width <= 0 && r.height <= 0) continue;
      }
      if (hasStopMeta(ch)) return true;
      const tag = String(ch.tagName || "").toUpperCase();
      const cls = getClasses(ch);
      const isIcon =
        tag === "MAT-ICON" ||
        tag === "GEM-ICON" ||
        cls.includes("google-symbols") ||
        cls.includes("material-icons");
      const glyph = String(ch.textContent || "").trim();
      if (isIcon && glyph && STOP_ICON_GLYPH_RE.test(glyph)) return true;
    }
    return false;
  }

  /** Parses leading slash model header or bracketed gear tag into picker sync parameters. */
  static resolveManualPickerRequest(promptText = "") {
    const raw = String(promptText ?? "");
    const slash = ModelTierExecutionHelper.parseHomeRowHeader(raw);
    if (slash && slash.model) {
      const bodyGear = !slash.hasExplicitGear
        ? GemxConfig.parsePromptGearTag(slash.promptBody || "")
        : "NONE";
      const rawGear = slash.hasExplicitGear
        ? slash.gear
        : bodyGear !== "NONE"
        ? bodyGear
        : slash.effectiveGear || "NONE";
      const gear = ModelTierExecutionHelper.normalizeGear(rawGear, "NONE") || "NONE";
      const modelFamily =
        slash.family || ModelTierExecutionHelper.extractModelFamily(slash.model);
      return {
          hasSlashHeader: true, model: slash.model, modelSlug: slash.modelSlug || "",
          modelFamily: modelFamily || "", gear, allowFamilySwitch: true
      };
    }
    const gear = GemxConfig.parsePromptGearTag(raw);
    return {
        hasSlashHeader: false, model: "", modelSlug: "", modelFamily: "", gear,
        allowFamilySwitch: false
    };
  }

  /** Builds the MV3 GEMX_ENSURE_THINKING_IN_TAB payload from a resolved picker request. */
  static buildEnsureThinkingMessage(req = {}) {
    const gear = String(req?.gear || "NONE").toUpperCase();
    const msg = {
      type: GemxConfig.MSG.ENSURE_THINKING_IN_TAB,
      targetLevel: gear === "NONE" ? "" : gear,
    };
    if (req?.model) {
      msg.model = req.model;
      msg.targetModel = req.model;
    }
    if (req?.allowFamilySwitch) {
      msg.allowFamilySwitch = true;
    }
    return msg;
  }

  /** Installs pre-send model/effort sync, sprint promotion, stream queue, and hotkeys. */
  static install({
    doc = globalThis.document,
    win = globalThis.window,
    hud,
    attachmentGuard = null,
    enterKeyGuard = null,
    runtimeMessenger,
    enableStreamSemaphore = GemxConfig.DEFAULT_ENABLE_STREAM_SEMAPHORE,
    onReportIssue = null,
    onUiSnapshot = null,
    evaluateBootstrapGuardFailure = InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure,
  } = {}) {
    const ctx = {
      doc,
      win,
      hud,
      runtimeMessenger,
      onReportIssue,
      onUiSnapshot,
      evaluateBootstrapGuardFailure,
      streamSemaphoreEnabled: Boolean(enableStreamSemaphore),
      lastVerifiedEffort: null,
      lastVerifiedModel: null,
      lastVerifiedPathname: String(win?.location?.pathname || ""),
      bypassNextSendGuard: false,
      bypassUnhandledBlockGate: false,
      pendingUnhandledWarning: null,
      syncInFlight: false,
      waitingOnStreamSlot: false,
    };
    PreSendThinkingGuard._initContext(ctx);
    const wiredAttachmentGuard = PreSendThinkingGuard._wireAttachmentGuard(ctx, attachmentGuard);
    const wiredEnterKeyGuard = PreSendThinkingGuard._wireEnterKeyGuard(
      ctx,
      enterKeyGuard,
      wiredAttachmentGuard
    );
    PreSendThinkingGuard._bindDocumentClick(ctx);
    PreSendThinkingGuard._bindWindowKeys(ctx);
    const setStreamSemaphoreEnabled = (enabled) => {
      ctx.streamSemaphoreEnabled = Boolean(enabled);
      if (!ctx.streamSemaphoreEnabled && ctx.waitingOnStreamSlot) {
        ctx.waitingOnStreamSlot = false;
        hud?.hideStreamQueueToast?.();
      }
      return ctx.streamSemaphoreEnabled;
    };
    const setVerifiedEffort = (gear, model = null) => {
      if (model !== null && model !== undefined) {
        const nextFam = ModelTierExecutionHelper.extractModelFamily(model) || null;
        if (nextFam && ctx.lastVerifiedModel && nextFam !== ctx.lastVerifiedModel) {
          ctx.lastVerifiedEffort = null;
        }
        ctx.lastVerifiedModel = nextFam;
      }
      const up = String(gear || "").trim().replace(/^\[+|\]+$/g, "").toUpperCase();
      if (up === "XHIGH" || up === "HIGH" || up === "MED" || up === "LOW") {
        ctx.lastVerifiedEffort = up;
        ctx.lastVerifiedPathname = String(win?.location?.pathname || "");
      } else if (!up || up === "NONE") {
        ctx.lastVerifiedEffort = null;
      }
    };
    return {
      getLastVerifiedEffort: () => ctx.syncEffortChatPathname(),
      getLastVerifiedModel: () => {
        ctx.syncEffortChatPathname();
        return ctx.lastVerifiedModel;
      },
      setVerifiedEffort,
      invalidateVerifiedEffort: () => {
        ctx.lastVerifiedEffort = null;
        ctx.lastVerifiedModel = null;
      },
      isStreamSemaphoreEnabled: () => ctx.streamSemaphoreEnabled,
      setStreamSemaphoreEnabled,
      isReplaySendActive: ctx.isReplaySendActive,
      getPendingUnhandledWarning: () => ctx.pendingUnhandledWarning,
      submitEditorPrompt: ctx.submitEditorPrompt,
      attachmentGuard: wiredAttachmentGuard,
      enterKeyGuard: wiredEnterKeyGuard,
    };
  }

  static _readEditorPromptText(editorEl, doc) {
    if (editorEl?.children?.length) {
      return String(ComposerDomStamper.serializeEditorMarkdown(editorEl) || "")
        .replace(/[\u200b\u00a0]/g, " ")
        .trim();
    }
    const raw =
      typeof editorEl?.innerText === "string"
        ? editorEl.innerText
        : editorEl?.textContent || PreSendThinkingGuard.readComposerPromptText(doc);
    return String(raw || "").replace(/[\u200b\u00a0]/g, " ").trim();
  }

  static async _acquireHighStreamLease(ctx, gear) {
    const isHigh = gear === "HIGH" || gear === "XHIGH";
    if (!ctx.streamSemaphoreEnabled || !isHigh) return false;
    try {
      const status = await ctx.runtimeMessenger({ type: GemxConfig.MSG.GET_STREAM_SEMAPHORE_STATUS });
      if (status?.ok && status.activeCount >= (status.maxConcurrentStreams || 1) && !status.holdsLease) {
        ctx.waitingOnStreamSlot = true;
        if (typeof ctx.hud?.showStreamQueueToast === "function") {
          ctx.hud.showStreamQueueToast({
            activeTabIds: status.activeTabIds || [],
            onSendNow: () => ctx.runtimeMessenger({ type: GemxConfig.MSG.OVERRIDE_STREAM_SLOT, gear: "HIGH" }),
          });
        } else {
          ctx.hud?.showNotice?.(
            "⏳ Queued behind active Gemini stream in another tab (press Alt+Shift+Enter to Send Now).",
            false
          );
        }
      }
      const lease = await ctx.runtimeMessenger({
        type: GemxConfig.MSG.ACQUIRE_STREAM_SLOT,
        gear: "HIGH",
        kind: "manual_high",
        wait: true,
      });
      return Boolean(!lease || lease.acquired !== false);
    } catch (_) {
      return false;
    } finally {
      ctx.waitingOnStreamSlot = false;
      ctx.hud?.hideStreamQueueToast?.();
    }
  }

  static _surfaceSyncFailure(ctx, req, res, submittedPromptTxt) {
    ctx.lastVerifiedEffort = null;
    ctx.lastVerifiedModel = null;
    const gearLabel = req.gear && req.gear !== "NONE" ? req.gear : req.model || "MED";
    const rawStatus = String(res?.statusCode || "").trim().toUpperCase();
    const effStatus =
      rawStatus ||
      (res?.quotaDowngraded === true
        ? GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED
        : GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI);
    if (effStatus === GemxConfig.PICKER_STATUS.EDITOR_BUSY) {
      ctx.hud?.hideQuotaOverrideToast?.();
      ctx.hud?.showNotice?.(
        res?.logMsg ||
          res?.error ||
          `⏳ Gemini is still busy (${res?.pageState || "active response"}) — wait for turn completion before sending [${gearLabel}].`,
        false
      );
      return;
    }
    const qDown = Boolean(
      effStatus === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED ||
        effStatus === GemxConfig.PICKER_STATUS.ERROR_QUOTA_GEAR_LOCKED ||
        res?.quotaDowngraded === true
    );
    ctx.hud?.showQuotaOverrideToast?.({
      gear: gearLabel,
      statusCode: effStatus,
      quotaDowngraded: qDown,
      pageState: res?.pageState || "",
      activeSummary: res?.activeSummary || "",
      logMsg: res?.logMsg || res?.error || "",
      onSendAnyway: () => ctx.replaySubmitNow(false, submittedPromptTxt),
      onStripGearAndSend: () => ctx.replaySubmitNow(true, submittedPromptTxt),
    });
  }

  static async _syncThinkingAndSubmit(ctx, req, submittedPromptTxt = "") {
    if (ctx.syncInFlight) return;
    ctx.syncInFlight = true;
    ctx.syncEffortChatPathname();
    if (req.modelFamily && ctx.lastVerifiedModel !== req.modelFamily) {
      ctx.lastVerifiedEffort = null;
    }
    ctx.hud?.hideQuotaOverrideToast?.();
    const gear = req.gear || "NONE";
    const targetLabel = req.model
      ? gear !== "NONE"
        ? `${req.model} · ${gear}`
        : req.model
      : gear;
    const cacheMatched =
      (!req.modelFamily || ctx.lastVerifiedModel === req.modelFamily) &&
      gear !== "NONE" &&
      ctx.lastVerifiedEffort === gear;
    if (!cacheMatched) {
      ctx.hud?.showNotice?.(`⚙️ Syncing thinking effort to [${targetLabel}]…`, false);
    }
    let acquiredHighSlot = false;
    let sentSuccess = false;
    try {
      const res = await ctx.runtimeMessenger(PreSendThinkingGuard.buildEnsureThinkingMessage(req));
      const isVerified = Boolean(
        res &&
          (res.verified === true ||
            (res.verified === undefined && res.ok === true && !res.statusCode && !res.quotaDowngraded && !res.error))
      );
      const evalFailOpen =
        typeof ctx.evaluateBootstrapGuardFailure === "function"
          ? ctx.evaluateBootstrapGuardFailure
          : InteractivePickerFailOpenPolicy.evaluateBootstrapGuardFailure;
      const fo = isVerified
        ? null
        : evalFailOpen(res, {
            gear: gear !== "NONE" ? gear : "MED",
            model: req.model || "",
            allowFamilySwitch: Boolean(req.allowFamilySwitch),
            promptText: submittedPromptTxt || PreSendThinkingGuard.readComposerPromptText(ctx.doc),
            isSprintRunning: Boolean(ctx.hud?.sprintController?.isRunning?.()),
          });
      if (isVerified || fo?.failOpen) {
        if (isVerified) {
          ctx.lastVerifiedEffort = gear !== "NONE" ? gear : null;
          if (req.modelFamily) ctx.lastVerifiedModel = req.modelFamily;
          ctx.lastVerifiedPathname = String(ctx.win?.location?.pathname || "");
          ctx.hud?.els?.noticeToast?.classList?.remove?.("visible");
        } else {
          ctx.lastVerifiedEffort = null;
          ctx.lastVerifiedModel = null;
          ctx.hud?.showNotice?.(fo.warning, false);
        }
        if (ctx.streamSemaphoreEnabled && (gear === "HIGH" || gear === "XHIGH")) {
          acquiredHighSlot = await PreSendThinkingGuard._acquireHighStreamLease(ctx, gear);
          if (!acquiredHighSlot) return;
        }
        await ctx.replaySubmitNow(false, submittedPromptTxt);
        sentSuccess = true;
        return;
      }
      PreSendThinkingGuard._surfaceSyncFailure(ctx, req, res, submittedPromptTxt);
    } catch (err) {
      ctx.lastVerifiedEffort = null;
      ctx.lastVerifiedModel = null;
      const formatted = HodoBridgeClient.formatRuntimeError(err);
      if (formatted.invalidated) {
        ctx.hud?.showNotice?.(formatted.message, true);
      } else {
        ctx.hud?.showQuotaOverrideToast?.({
          gear: gear !== "NONE" ? gear : req.model || "MED",
          statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI,
          quotaDowngraded: false,
          activeSummary: "sync error",
          logMsg: formatted.message,
          onSendAnyway: () => ctx.replaySubmitNow(false, submittedPromptTxt),
          onStripGearAndSend: () => ctx.replaySubmitNow(true, submittedPromptTxt),
        });
      }
    } finally {
      if (acquiredHighSlot && !sentSuccess) {
        ctx.runtimeMessenger({ type: GemxConfig.MSG.RELEASE_STREAM_SLOT, reason: "sync_not_sent" }).catch(() => {});
      }
      ctx.syncInFlight = false;
    }
  }

  static _stampComposerSync(ctx, stripGearTag = false) {
    const hasCompaction = typeof ctx.hud?.compactionGuard?.stampComposerDomSync === "function";
    if (hasCompaction) ctx.hud.compactionGuard.stampComposerDomSync(ctx.doc, { stripGearTag: Boolean(stripGearTag) });
    const tracker = ctx.hud?.dispositionTracker;
    if (!tracker || typeof tracker.stampOutboundPrompt !== "function") return null;
    tracker.syncPathScope?.(String(ctx.win?.location?.pathname || "/app"));
    const editor = ComposerDomStamper.findComposerEditor(ctx.doc);
    if (!editor) return null;
    const turns = Array.isArray(ctx.hud?.turns) ? ctx.hud.turns : null;
    const turnIndex = (turns ? turns.filter((t) => t && !t.isStreaming).length : 0) + 1;
    const stampOpts = { ...(turns && turns.length > 0 ? { turns } : {}), turnIndex, inferCtx: ctx.hud };
    const previewLine = tracker.formatReceiptLine(stampOpts);
    const rawCheck = String(editor.textContent ?? editor.innerText ?? "");
    if (!previewLine && !/WMC-BLOCK-RECEIPTS/i.test(rawCheck)) return null;
    const hasDomKids = Boolean(
      editor.children &&
        editor.children.length > 0 &&
        typeof ctx.doc?.createElement === "function" &&
        typeof editor.appendChild === "function"
    );
    if (!hasDomKids) {
      const baseTxt = !hasCompaction && stripGearTag ? GemxConfig.stripLeadingGearTag(rawCheck) : rawCheck;
      const plainRes = tracker.stampOutboundPrompt(baseTxt, stampOpts);
      try { if ("innerText" in editor) editor.innerText = plainRes.promptText; } catch (_) {}
      try { editor.textContent = plainRes.promptText; } catch (_) {}
      return plainRes;
    }
    const kvLines = [];
    for (const ch of Array.from(editor.children)) {
      const t = ComposerDomStamper.stripZeroWidthText(ch?.textContent || "").trim();
      if (t && /^\[WMC-KV/i.test(t) && !BlockDispositionTracker.isReceiptLine(t)) {
        for (const ln of t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          if (!BlockDispositionTracker.isReceiptLine(ln)) kvLines.push(ln);
        }
      }
    }
    return ComposerDomStamper.stampComposerDomSync(ctx.doc, {
      stripGearTag: Boolean(stripGearTag && !hasCompaction),
      stampTextFn: (bodyTxt) =>
        tracker.stampOutboundPrompt(kvLines.length > 0 ? `${bodyTxt}\n\n${kvLines.join("\n")}` : bodyTxt, stampOpts),
    });
  }

  static _gateUnhandledBlocksPreSend(ctx, promptTxt = "", resumeSendFn = null) {
    if (ctx.bypassUnhandledBlockGate || ctx.isReplaySendActive() || ctx.isBridgeOfflineOrOrange?.()) return false;
    const tracker = ctx.hud?.dispositionTracker;
    if (!tracker || typeof tracker.evaluatePreSend !== "function") return false;
    if (ctx.isStagedSprintPrompt(promptTxt)) return false;
    const yoloActive = Boolean(
      ctx.hud?._isAutonomousSprintTurnActive?.() || ctx.hud?.sprintController?.isRunning?.()
    );
    if (yoloActive) return false;
    tracker.syncPathScope?.(String(ctx.win?.location?.pathname || "/app"));
    const verdict = tracker.evaluatePreSend(ctx.hud?.turns || [], { inferCtx: ctx.hud, yoloActive });
    if (!verdict?.shouldWarn) return false;
    const runResume = async () => {
      ctx.pendingUnhandledWarning = null;
      ctx.bypassUnhandledBlockGate = true;
      try { await resumeSendFn?.(); } finally { ctx.bypassUnhandledBlockGate = false; }
    };
    const handle = tracker.showPreSendWarningModal?.(ctx.doc, verdict, {
      hostEl: ctx.doc?.body || ctx.doc?.documentElement || ctx.hud?.shadow || null,
      onSkipAllAndSend: async () => { ctx.hud?._decorateCaptureBlocks?.({ force: true }); await runResume(); },
      onSendAnyway: runResume,
      onCancel: () => { ctx.pendingUnhandledWarning = null; },
    });
    ctx.pendingUnhandledWarning = {
      verdict,
      modal: handle?.modal || null,
      close: handle?.close || null,
      sendAnyway: runResume,
    };
    if (!handle) ctx.hud?.showNotice?.(verdict.warningMessage, true);
    return true;
  }

  static _bindDocumentClick(ctx) {
    if (typeof ctx.doc?.addEventListener !== "function") return;
    ctx.doc.addEventListener("click", (e) => {
      if (typeof e?.target?.closest !== "function") return;
      if (e.target.closest("#wmc-gemx-root") || e.target.closest("[data-gemx-injected]")) return;
      if (e.isTrusted !== false && e.target.closest(MODE_PICKER_INVALIDATION_SEL)) {
        ctx.lastVerifiedEffort = null;
        ctx.lastVerifiedModel = null;
        return;
      }
      const sendBtn = e.target.closest(SEND_BUTTON_INTERCEPT_SEL);
      if (!sendBtn || PreSendThinkingGuard.isStopResponseButton(sendBtn, e.target)) return;
      if (ctx.isReplaySendActive()) { ctx.bypassNextSendGuard = false; return; }
      if (ctx.isBridgeOfflineOrOrange?.()) return;
      const promptTxt = PreSendThinkingGuard.readComposerPromptText(ctx.doc);
      if (
        PreSendThinkingGuard._gateUnhandledBlocksPreSend(ctx, promptTxt, () =>
          ctx.submitEditorPrompt(null, { bypassUnhandledGate: true })
        )
      ) {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        return;
      }
      const req = PreSendThinkingGuard.resolveManualPickerRequest(promptTxt);
      if (ctx.shouldInterceptRequest(req)) {
        if (!ctx.isStagedSprintPrompt(promptTxt)) ctx.routeComposerSendToSprintOrPause(promptTxt);
        e.preventDefault();
        e.stopImmediatePropagation?.();
        PreSendThinkingGuard._syncThinkingAndSubmit(ctx, req, promptTxt);
        return;
      }
      ctx.routeComposerSendToSprintOrPause(promptTxt);
      PreSendThinkingGuard._stampComposerSync(ctx, false);
      if (req.gear === "NONE" && !req.model) ctx.hud?.attachController?.resetChainCount?.();
    }, true);
  }

  static _handleAltHotkeys(ctx, e) {
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
      if (e.key === "Enter" || e.code === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        if (ctx.waitingOnStreamSlot) {
          ctx.runtimeMessenger({ type: GemxConfig.MSG.OVERRIDE_STREAM_SLOT, gear: "HIGH" }).catch(() => {});
        } else if (ctx.pendingUnhandledWarning) {
          ctx.pendingUnhandledWarning.close?.();
          ctx.pendingUnhandledWarning
            .sendAnyway?.()
            .catch((err) => ctx.hud?.showNotice?.(`Send override error: ${err?.message || String(err)}`, true));
        } else if (ctx.hud?.pendingQuotaOverride) {
          ctx.hud.triggerQuotaSendAnyway();
        } else {
          const curPrompt = PreSendThinkingGuard.readComposerPromptText(ctx.doc);
          if (!ctx.isStagedSprintPrompt(curPrompt)) ctx.routeComposerSendToSprintOrPause(curPrompt);
          ctx.replaySubmitNow(false, curPrompt).catch((err) =>
            ctx.hud?.showNotice?.(`Send override error: ${err?.message || String(err)}`, true)
          );
        }
        return true;
      }
      if (e.code === "KeyB" && typeof ctx.onReportIssue === "function") {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        Promise.resolve(ctx.onReportIssue()).catch((err) =>
          ctx.hud?.showNotice?.(`Report Issue failed: ${err?.message || String(err)}`, true)
        );
        return true;
      }
      if (e.code === "KeyD" && typeof ctx.onUiSnapshot === "function") {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        Promise.resolve(ctx.onUiSnapshot()).catch((err) =>
          ctx.hud?.showNotice?.(`Snap UI failed: ${err?.message || String(err)}`, true)
        );
        return true;
      }
    }
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const navMap = {
        Home: () => ctx.hud.scrollToChatTop(),
        ArrowUp: () => ctx.hud.navigateTurn("prev"),
        PageUp: () => ctx.hud.navigateTurn("prev"),
        ArrowDown: () => ctx.hud.navigateTurn("next"),
        PageDown: () => ctx.hud.navigateTurn("next"),
        KeyR: () => ctx.hud.navigateTurn("replyTop"),
        KeyB: () => ctx.hud.triggerBugTriage(),
        KeyS: () => ctx.hud.toggleDrawer("sprint"),
        KeyT: () => ctx.hud.toggleDrawer("toc"),
        KeyK: () => ctx.hud.toggleDrawer("kv"),
      };
      if (navMap[e.code]) { e.preventDefault(); navMap[e.code](); }
      return true;
    }
    return false;
  }

  static _bindWindowKeys(ctx) {
    if (typeof ctx.win?.addEventListener !== "function") return;
    ctx.win.addEventListener("popstate", () => ctx.syncEffortChatPathname());
    ctx.win.addEventListener("keydown", (e) => {
      if (!e || PreSendThinkingGuard._handleAltHotkeys(ctx, e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing && (e.key === "Enter" || e.code === "Enter")) {
        const active = ctx.doc?.activeElement;
        if (typeof active?.closest !== "function" || !active.closest(".ql-editor")) return;
        if (ctx.isReplaySendActive()) { ctx.bypassNextSendGuard = false; return; }
        e.preventDefault();
        e.stopImmediatePropagation?.();
        ctx.submitEditorPrompt(active).catch((err) =>
          ctx.hud?.showNotice?.(`Send error: ${err?.message || String(err)}`, true)
        );
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
        const active = ctx.doc?.activeElement;
        if (typeof active?.closest !== "function" || !active.closest(".ql-editor")) return;
        if (ctx.isReplaySendActive()) { ctx.bypassNextSendGuard = false; return; }
        if (ctx.isBridgeOfflineOrOrange?.()) return;
        const cleanTxt = PreSendThinkingGuard._readEditorPromptText(active, ctx.doc);
        if (
          PreSendThinkingGuard._gateUnhandledBlocksPreSend(ctx, cleanTxt, () =>
            ctx.submitEditorPrompt(active, { bypassUnhandledGate: true })
          )
        ) {
          e.preventDefault();
          e.stopImmediatePropagation?.();
          return;
        }
        const req = PreSendThinkingGuard.resolveManualPickerRequest(cleanTxt);
        if (ctx.shouldInterceptRequest(req)) {
          if (!ctx.isStagedSprintPrompt(cleanTxt)) ctx.routeComposerSendToSprintOrPause(cleanTxt);
          e.preventDefault();
          e.stopImmediatePropagation?.();
          PreSendThinkingGuard._syncThinkingAndSubmit(ctx, req, cleanTxt);
          return;
        }
        ctx.routeComposerSendToSprintOrPause(cleanTxt);
        PreSendThinkingGuard._stampComposerSync(ctx, false);
        if (req.gear === "NONE" && !req.model) ctx.hud?.attachController?.resetChainCount?.();
      }
    }, true);
  }

  static _wireAttachmentGuard(ctx, explicitGuard = null) {
    const guard = explicitGuard || ctx.hud?.attachmentGuard || null;
    if (!guard || typeof guard !== "object") return null;
    if (ctx.hud) ctx.hud._isReplaySendActive = ctx.isReplaySendActive;
    const prevBypass = guard.shouldBypass;
    guard.shouldBypass = (evt) =>
      Boolean(
        ctx.isReplaySendActive() ||
          ctx.isBridgeOfflineOrOrange?.() ||
          (typeof prevBypass === "function" && prevBypass(evt))
      );
    if (!guard.onForceSubmit) {
      guard.onForceSubmit = async (pending) => {
        await ctx.submitEditorPrompt(pending?.editorEl || null);
      };
    }
    guard.install?.();
    return guard;
  }

  static _wireEnterKeyGuard(ctx, explicitEnterGuard = null, attachmentGuard = null) {
    const enterGuard = explicitEnterGuard || ctx.hud?.enterKeyGuard || null;
    if (!enterGuard || typeof enterGuard !== "object") return null;
    enterGuard.isReplaySendActive = ctx.isReplaySendActive;
    if (!enterGuard.onSubmitSend) {
      enterGuard.onSubmitSend = (editorEl) => {
        ctx.submitEditorPrompt(editorEl || null).catch((err) =>
          ctx.hud?.showNotice?.(`Send error: ${err?.message || String(err)}`, true)
        );
      };
    }
    enterGuard.install?.();
    if (attachmentGuard) enterGuard.bindAttachmentGuard?.(attachmentGuard);
    return enterGuard;
  }

  static _initContext(ctx) {
    ctx.syncEffortChatPathname = () => {
      const curPath = String(ctx.win?.location?.pathname || "");
      if (curPath && ctx.lastVerifiedPathname && curPath !== ctx.lastVerifiedPathname) {
        ctx.lastVerifiedEffort = null;
        ctx.lastVerifiedModel = null;
      }
      if (curPath) ctx.lastVerifiedPathname = curPath;
      return ctx.lastVerifiedEffort;
    };
    ctx.isBridgeOfflineOrOrange = () => {
      const h = ctx.hud;
      if (!h) return false;
      if (h.bridgeDrifted === true || h.versionDrift === true || h._notifiedInvalidated === true) return true;
      if (Boolean(h.bridge) && h.bridgeOnline === false) return true;
      if (["offline", "orange", "amber", "warn", "degraded", "invalidated"].includes(String(h.bridgeStatus || "").toLowerCase())) {
        return true;
      }
      return /\b(?:offline|orange|amber|warn|drift|invalidated|err)\b/.test(
        String(h.els?.statusDot?.className || h.els?.dot?.className || "").toLowerCase()
      );
    };
    ctx.isStagedSprintPrompt = (txt = "") => Boolean(ctx.hud?.sprintController?.isStagedSprintPrompt?.(txt));
    ctx.routeComposerSendToSprintOrPause = (txt = "") => {
      if (!ctx.hud) return false;
      if (typeof ctx.hud.notifyManualUserSend === "function") return ctx.hud.notifyManualUserSend(txt);
      if (ctx.hud.sprintController?.promoteStagedComposerSend?.(txt)) return false;
      if (ctx.hud.sprintController?.pauseForManualUserSend?.(txt)) {
        ctx.hud.showNotice?.("⏸ Auto-Sprint paused because a manual prompt was submitted.", false);
        return true;
      }
      return false;
    };
    ctx.isReplaySendActive = () =>
      Boolean(
        ctx.bypassNextSendGuard ||
          ctx.win?.__WMC_GEMX_REPLAYING_SEND__ ||
          ctx.doc?.documentElement?.getAttribute?.("data-wmc-gemx-replaying-send") === "1"
      );
    ctx.replaySubmitNow = async (stripGearTag = false, submittedPromptTxt = "") => {
      ctx.bypassNextSendGuard = true;
      try {
        const offline = ctx.isBridgeOfflineOrOrange();
        if (!offline) PreSendThinkingGuard._stampComposerSync(ctx, Boolean(stripGearTag));
        if (offline && ComposerEnterKeyGuard.clickSendButtonFallback(ctx.doc)) return;
        const sendRes = await ctx.runtimeMessenger({
          type: GemxConfig.MSG.TRIGGER_SEND_IN_TAB,
          stripGearTag: Boolean(stripGearTag),
        });
        if (!sendRes?.ok) {
          if (offline && ComposerEnterKeyGuard.clickSendButtonFallback(ctx.doc)) return;
          throw new Error(sendRes?.error || "Failed to trigger send in tab.");
        }
        if (submittedPromptTxt && ctx.isStagedSprintPrompt(submittedPromptTxt)) {
          ctx.routeComposerSendToSprintOrPause(submittedPromptTxt);
        }
        ctx.hud?.attachController?.resetChainCount?.();
      } finally {
        ctx.bypassNextSendGuard = false;
      }
    };
    ctx.shouldInterceptRequest = (req) => {
      ctx.syncEffortChatPathname();
      if (ctx.isBridgeOfflineOrOrange()) return false;
      if (req?.model && req.allowFamilySwitch) {
        if (req.modelFamily && ctx.lastVerifiedModel && req.modelFamily !== ctx.lastVerifiedModel) {
          ctx.lastVerifiedEffort = null;
          ctx.lastVerifiedModel = null;
        }
        return true;
      }
      return req?.gear === "XHIGH" || req?.gear === "HIGH" || req?.gear === "MED" || req?.gear === "LOW";
    };
    ctx.submitEditorPrompt = async (editorEl = null, opts = {}) => {
      const ed = editorEl || ComposerDomStamper.findComposerEditor(ctx.doc) || ctx.doc?.activeElement;
      const cleanTxt = PreSendThinkingGuard._readEditorPromptText(ed, ctx.doc);
      if (
        !opts?.bypassUnhandledGate &&
        PreSendThinkingGuard._gateUnhandledBlocksPreSend(ctx, cleanTxt, () =>
          ctx.submitEditorPrompt(ed, { bypassUnhandledGate: true })
        )
      ) {
        return { ok: false, blockedByUnhandledBlocks: true };
      }
      const req = PreSendThinkingGuard.resolveManualPickerRequest(cleanTxt);
      if (ctx.shouldInterceptRequest(req)) {
        if (!ctx.isStagedSprintPrompt(cleanTxt)) ctx.routeComposerSendToSprintOrPause(cleanTxt);
        await PreSendThinkingGuard._syncThinkingAndSubmit(ctx, req, cleanTxt);
        return { ok: true };
      }
      if (!ctx.isStagedSprintPrompt(cleanTxt)) ctx.routeComposerSendToSprintOrPause(cleanTxt);
      await ctx.replaySubmitNow(false, cleanTxt);
      return { ok: true };
    };
  }
}
