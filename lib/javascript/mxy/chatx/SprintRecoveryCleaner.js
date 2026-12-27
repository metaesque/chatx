// Host-only callback binder, Illegal invocation normalizer, pre-resume
// composer/chip/toast cleaner, and monotonic test-run watermark helper.

import { GeminiComposerUploader } from "../core/chromex/GeminiComposerUploader.js";
import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { FailureLogDeduplicator } from "./FailureLogDeduplicator.js";
import { HudToastSurfaceHelper } from "./HudToastSurfaceHelper.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";

const COMPOSER_ROOT_SEL =
  "input-container, rich-textarea, .input-area, .input-area-container, " +
  ".uploader-file-preview-container, [data-composer-tray]";
const EXCLUDED_ANCESTOR_SEL =
  "user-query, model-response, message-content, #wmc-gemx-root, [data-gemx-injected]";
const REMOVE_BTN_SEL =
  'button[aria-label*="Remove" i], button[aria-label*="Delete" i], ' +
  'button[aria-label*="Cancel" i], button[matChipRemove], .remove-button, ' +
  '[data-test-id*="remove" i], [data-test-id*="cancel" i], [data-chip-remove]';
const MACHINE_DRAFT_SIGNATURE_RE =
  /^(?:\[(?:XHIGH|HIGH|MED|LOW|NONE)\]\s*)?(?:###\s+SPRINT\s+AUTOMATED\b|###\s+TRACK\s+[AB]\b|###\s+`?\[(?:PROBE|READ)\]`?\s+(?:Execution|Workspace File)\s+Results\b|IMPORTANT:\s+I sent you the above prompt\b|IMPORTANT:\s+Turn\s+#?\d+\s+aborted\b|Missing expected_files in Batch\b|Mode B 422\b|422 repair draft\b)/i;
const STALE_PRE_DISCOVERY_KIND_RE =
  /^(?:repair_tests|stream_retry|hard_stop_retry|missing_files|incomplete_batch|quarantine_repair|resume_retry)$/i;

/** Host-only callback binder, error normalizer, and pre-resume cleaner. */
export class SprintRecoveryCleaner {
  /** Bind a true host global function to receiver via Reflect.apply. */
  static bindHostGlobal(fn, receiver = globalThis) {
    if (typeof fn !== "function") return null;
    const chromeRt = globalThis.chrome?.runtime || null;
    if (chromeRt && fn === chromeRt.sendMessage) {
      return SprintRecoveryCleaner.bindRuntimeMessenger(fn, { chromeRuntime: chromeRt });
    }
    if (fn._wmcHostBound === true || fn._wmcBoundHost === true) return fn;
    const target = receiver ?? globalThis;
    const bound = function hostGlobalBound(...args) {
      return Reflect.apply(fn, target, args);
    };
    Object.defineProperty(bound, "_wmcHostBound", { value: true });
    return bound;
  }

  /** Bind chrome.runtime.sendMessage to chrome.runtime; never bind to ctrl. */
  static bindRuntimeMessenger(fn, opts = {}) {
    if (typeof fn !== "function") return null;
    if (fn._wmcMessengerBound === true) return fn;
    const resolveRt = () => opts?.chromeRuntime || opts?.chromeApi?.runtime || opts?.win?.chrome?.runtime || opts?.doc?.defaultView?.chrome?.runtime || globalThis.chrome?.runtime || null;
    const initRt = resolveRt();
    const wrapped = function safeRuntimeMessenger(...args) {
      const liveRt = resolveRt() || initRt;
      return Reflect.apply(fn, liveRt && fn === liveRt.sendMessage ? liveRt : undefined, args);
    };
    Object.defineProperty(wrapped, "_wmcMessengerBound", { value: true });
    return wrapped;
  }

  /** Wrap a host timer so timer and callback run with host receiver. */
  static wrapHostTimer(rawTimer, receiver = globalThis) {
    if (typeof rawTimer !== "function") return null;
    if (rawTimer._wmcTimerWrapped === true) return rawTimer;
    const target = receiver ?? globalThis;
    const boundTimer = SprintRecoveryCleaner.bindHostGlobal(rawTimer, target);
    const wrapped = function hostTimerWrapped(cb, ...rest) {
      const safeCb =
        typeof cb === "function"
          ? function hostTimerCallback(...cbArgs) {
              return Reflect.apply(cb, target, cbArgs);
            }
          : cb;
      return boundTimer(safeCb, ...rest);
    };
    Object.defineProperty(wrapped, "_wmcTimerWrapped", { value: true });
    Object.defineProperty(wrapped, "_wmcHostBound", { value: true });
    return wrapped;
  }

  static _resolveObjectCallback(directFn, fallbackPairs = [], fallbackBase = null) {
    const guardCallable = (fn, owner = null) => {
      if (typeof fn !== "function") return null;
      const chromeRt = globalThis.chrome?.runtime || null;
      if (chromeRt && fn === chromeRt.sendMessage) {
        return SprintRecoveryCleaner.bindRuntimeMessenger(fn, { chromeRuntime: chromeRt });
      }
      if (owner && typeof owner === "object") {
        return (...args) => Reflect.apply(fn, owner, args);
      }
      return (...args) => Reflect.apply(fn, undefined, args);
    };
    if (typeof directFn === "function") return guardCallable(directFn, null);
    for (const [owner, fn] of fallbackPairs) {
      if (typeof fn === "function") return guardCallable(fn, owner);
    }
    return typeof fallbackBase === "function" ? fallbackBase : null;
  }

  /** Bind only host globals to globalThis; preserve object callbacks. */
  static bindStreamRetryCallbacks(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const base = src.tracker?._hostBindings || {};
    const bindHost = SprintRecoveryCleaner.bindHostGlobal;
    const wrapTimer = SprintRecoveryCleaner.wrapHostTimer;
    const bindMsg = SprintRecoveryCleaner.bindRuntimeMessenger;
    const pickHost = (fn, key, gFn) => bindHost(fn) || base[key] || bindHost(gFn);
    const pickTimer = (fn, key, gFn) => wrapTimer(fn) || base[key] || wrapTimer(gFn);
    const setTimeout = pickTimer(src.setTimeoutFn || src.setTimeout, "setTimeout", globalThis.setTimeout);
    const sleep =
      SprintRecoveryCleaner._resolveObjectCallback(
        src.sleepFn || src.sleep,
        [
          [src.sprintController, src.sprintController?.sleepFn],
          [src.sprintController, src.sprintController?._sleep],
        ],
        base.sleep
      ) ||
      ((ms) =>
        new Promise((res) =>
          setTimeout ? setTimeout(() => res(), Math.max(0, Number(ms) || 0)) : res()
        ));

    return {
      setTimeout,
      clearTimeout: pickHost(src.clearTimeoutFn || src.clearTimeout, "clearTimeout", globalThis.clearTimeout),
      setInterval: pickTimer(src.setIntervalFn || src.setInterval, "setInterval", globalThis.setInterval),
      clearInterval: pickHost(src.clearIntervalFn || src.clearInterval, "clearInterval", globalThis.clearInterval),
      requestAnimationFrame: pickTimer(
        src.requestAnimationFrameFn || src.requestAnimationFrame,
        "requestAnimationFrame",
        globalThis.requestAnimationFrame
      ),
      fetch: pickHost(src.fetchFn || src.fetch, "fetch", globalThis.fetch),
      sleep,
      domCallback: SprintRecoveryCleaner._resolveObjectCallback(src.domCallback || src.onDomSettle, [], base.domCallback),
      getLatestTurn: SprintRecoveryCleaner._resolveObjectCallback(src.getLatestTurn, [], base.getLatestTurn),
      runtimeMessenger:
        bindMsg(src.runtimeMessenger, src) ||
        bindMsg(src.sprintController?.runtimeMessenger, src) ||
        bindMsg(src.injector?.runtimeMessenger, src) ||
        bindMsg(base.runtimeMessenger, src),
    };
  }

  static _addNormalizedUploadName(targetSet, rawVal) {
    const cands =
      rawVal && typeof rawVal === "object"
        ? [rawVal.uploadName, rawVal.upload_name, rawVal.safeName, rawVal.name]
        : [rawVal];
    for (const item of cands) {
      const clean = String(item || "").trim();
      if (!clean) continue;
      targetSet.add(clean.toLowerCase());
      const safe = GeminiComposerUploader.toSafeUploadName(clean).trim().toLowerCase();
      if (safe) targetSet.add(safe);
    }
  }

  /** Collect lowercase committed upload names across settled turns and state. */
  static collectCommittedUploadNames(sources = {}) {
    const src = sources && typeof sources === "object" ? sources : {};
    const out = new Set();
    const rawCutoff = src.abortedTurnNumber;
    const cutoff =
      rawCutoff !== null && rawCutoff !== undefined && Number.isFinite(Number(rawCutoff))
        ? Number(rawCutoff)
        : null;
    for (const t of Array.isArray(src.turns) ? src.turns : []) {
      if (!t || t.isStreaming || t.explicitErrorText || t.failureVerdict?.isFailed) continue;
      if (cutoff !== null && cutoff > 0 && Number(t.turnNumber) >= cutoff) continue;
      for (const chip of Array.isArray(t.attachedChips) ? t.attachedChips : []) {
        SprintRecoveryCleaner._addNormalizedUploadName(out, chip);
      }
    }
    const pools = [
      src.committedUploadNames,
      src.sprintController?.state?.committedUploadNames,
      src.injector?.committedUploadNames,
      src.injector?.uploadedRegistry?.committedUploadNames,
    ];
    for (const pool of pools) {
      if (!pool || typeof pool[Symbol.iterator] !== "function") continue;
      for (const entry of pool) {
        if (entry && typeof entry === "object" && cutoff !== null && cutoff > 0 && Number(entry.turnNumber) >= cutoff) {
          continue;
        }
        SprintRecoveryCleaner._addNormalizedUploadName(out, entry);
      }
    }
    return out;
  }

  /** Return true when err represents a TypeError Illegal invocation. */
  static isIllegalInvocationError(err) {
    const raw =
      err && typeof err === "object"
        ? String(err.error || err.message || "")
        : String(err || "");
    return /illegal invocation/i.test(raw);
  }

  /** Normalize MV3 relay and Illegal invocation errors without throwing. */
  static normalizeBridgeError(err, fallbackMsg = "Extension background relay error") {
    const rawMsg = err && typeof err === "object" && err.message ? String(err.message) : String(err || "");
    if (/extension context invalidated/i.test(rawMsg)) {
      return { invalidated: true, illegalInvocation: false, message: "Extension reloaded — refresh this Gemini tab (Cmd+R) to reconnect GemX." };
    }
    if (SprintRecoveryCleaner.isIllegalInvocationError(rawMsg)) {
      return { invalidated: false, illegalInvocation: true, message: `Illegal invocation normalized safely: ${rawMsg || "Illegal invocation"}` };
    }
    return { invalidated: false, illegalInvocation: false, message: rawMsg || fallbackMsg };
  }

  static _readEditorRawText(editor) {
    if (!editor) return "";
    if (Array.isArray(editor.children) && editor.children.length > 0) {
      const ser = ComposerDomStamper.serializeEditorMarkdown(editor);
      if (ser) return ser;
    }
    return String(editor.innerText ?? editor.textContent ?? editor.value ?? "");
  }

  /** Return true when composer text matches a machine-staged draft. */
  static isMachineStagedDraft(rawText = "", ctx = {}) {
    const clean = String(rawText || "").trim();
    if (!clean) return false;
    const hash = StagedDraftRevoker.computePromptHash(clean);
    if (ctx.prov?.autoStagedPromptHash && hash === ctx.prov.autoStagedPromptHash) {
      return true;
    }
    if (ctx.pendingPrompt && hash === StagedDraftRevoker.computePromptHash(ctx.pendingPrompt)) {
      return true;
    }
    if (typeof ctx.ctrl?.isStagedSprintPrompt === "function" && ctx.ctrl.isStagedSprintPrompt(clean)) {
      return true;
    }
    const rt = ctx.doc?.defaultView?.__WMC_GEMINI_RUNTIME__ || globalThis.window?.__WMC_GEMINI_RUNTIME__;
    if (typeof rt?.doesDraftMatchBotPrompt === "function" && rt.doesDraftMatchBotPrompt(ctx.editor || null)) {
      return true;
    }
    if (/\[WMC-KV(?:-PAD)?\b/i.test(clean) || /\[OO-HEADROOM:/i.test(clean)) {
      return true;
    }
    return MACHINE_DRAFT_SIGNATURE_RE.test(clean);
  }

  /** Remove all composer attachment chips and clear staged log records. */
  static removeAllComposerChips(doc, opts = {}) {
    const removed = [];
    const recordName = (raw) => {
      const clean = String(raw || "").replace(/^(?:remove|delete|cancel|unattach)\s+(?:file|audio|media|attachment)?\s*/i, "").trim();
      if (clean && !removed.includes(clean)) removed.push(clean);
    };
    if (doc) {
      try {
        for (const lbl of GeminiComposerUploader.clearComposerAttachmentChips(doc)?.removedLabels || []) recordName(lbl);
      } catch (_) {}
      const roots = typeof doc.querySelectorAll === "function" ? Array.from(doc.querySelectorAll(COMPOSER_ROOT_SEL)) : [];
      for (const root of roots.length > 0 ? roots : [doc]) {
        if (typeof root?.querySelectorAll !== "function") continue;
        for (const btn of Array.from(root.querySelectorAll(REMOVE_BTN_SEL))) {
          if (btn?.closest?.(EXCLUDED_ANCESTOR_SEL) || typeof btn.click !== "function") continue;
          const lbl = btn.getAttribute?.("aria-label") || btn.parentElement?.getAttribute?.("data-composer-chip") || btn.parentElement?.textContent || "chip";
          btn.click();
          recordName(lbl);
        }
        for (const chip of Array.from(root.querySelectorAll("[data-composer-chip]"))) {
          if (chip?.closest?.(EXCLUDED_ANCESTOR_SEL)) continue;
          const lbl = chip.getAttribute?.("data-composer-chip") || chip.textContent || "chip";
          chip.remove?.();
          recordName(lbl);
        }
      }
    }
    if (opts?.injector) FailureLogDeduplicator.clearComposerStagedSpecs(opts.injector);
    return removed;
  }

  static _isFailureLogChipLabel(rawLabel = "") {
    const clean = String(rawLabel || "")
      .replace(/^(?:remove|delete|cancel|unattach)\s+(?:file|audio|media|attachment)?\s*/i, "")
      .trim();
    if (!clean) return false;
    if (FailureLogDeduplicator.isFailureLogRecord({ name: clean, uploadName: clean })) return true;
    return /(?:^|[\s_/-])(?:last_test_output|test_failure|quarantine_error)s?\b|sprint_[a-z0-9_.-]*_fail_\d+/i.test(clean);
  }

  /** Remove only failure-log composer attachment chips and clear staged log specs. */
  static removeFailureLogComposerChips(doc, opts = {}) {
    const removed = [];
    const seenBtns = opts?.seenBtns instanceof Set ? opts.seenBtns : new Set();
    const excludedLow = new Set(
      (Array.isArray(opts?.excludeNames) ? opts.excludeNames : [])
        .map((n) => String(n || "").trim().toLowerCase())
        .filter(Boolean)
    );
    const cleanChipName = (raw) =>
      String(raw || "")
        .replace(/^(?:remove|delete|cancel|unattach)\s+(?:file|audio|media|attachment)?\s*/i, "")
        .trim();
    const recordName = (clean) => {
      if (clean && !removed.includes(clean)) removed.push(clean);
    };
    if (doc && typeof doc.querySelectorAll === "function") {
      const roots = Array.from(doc.querySelectorAll(COMPOSER_ROOT_SEL));
      for (const root of roots.length > 0 ? roots : [doc]) {
        if (typeof root?.querySelectorAll !== "function") continue;
        for (const btn of Array.from(root.querySelectorAll(REMOVE_BTN_SEL))) {
          if (!btn || seenBtns.has(btn) || btn.closest?.(EXCLUDED_ANCESTOR_SEL)) continue;
          const lbl =
            btn.parentElement?.getAttribute?.("data-composer-chip") ||
            btn.getAttribute?.("aria-label") ||
            btn.parentElement?.textContent ||
            "";
          const clean = cleanChipName(lbl);
          if (!clean || excludedLow.has(clean.toLowerCase())) continue;
          if (SprintRecoveryCleaner._isFailureLogChipLabel(clean) && typeof btn.click === "function") {
            seenBtns.add(btn);
            excludedLow.add(clean.toLowerCase());
            btn.click();
            recordName(clean);
          }
        }
        for (const chip of Array.from(root.querySelectorAll("[data-composer-chip]"))) {
          if (chip?.closest?.(EXCLUDED_ANCESTOR_SEL)) continue;
          const hasBtn = typeof chip.querySelector === "function" && Boolean(chip.querySelector(REMOVE_BTN_SEL));
          const clean = cleanChipName(chip.getAttribute?.("data-composer-chip") || chip.textContent || "");
          if (!hasBtn && clean && !excludedLow.has(clean.toLowerCase()) && SprintRecoveryCleaner._isFailureLogChipLabel(clean)) {
            excludedLow.add(clean.toLowerCase());
            chip.remove?.();
            recordName(clean);
          }
        }
      }
    }
    if (removed.length > 0 && opts?.injector) {
      FailureLogDeduplicator.clearComposerStagedSpecs(opts.injector);
    }
    return removed;
  }

  /** Auto-dismiss the Tests Failed / Attach Log & Fix toast banner. */
  static dismissTestFailureToast(hud, opts = {}) {
    if (!hud || typeof hud !== "object") return false;
    if (HudToastSurfaceHelper.shouldKeepTestFailureToast(hud, opts)) return false;
    const prevMeta = hud.pendingFailedTestMeta || null;
    hud.pendingFailedTestMeta = null;
    let dismissed = Boolean(prevMeta);
    if (hud.els?.testToast?.classList) {
      if (hud.els.testToast.classList.contains?.("visible")) dismissed = true;
      hud.els.testToast.classList.remove?.("visible");
    }
    if (opts?.ackServer && prevMeta && typeof hud.bridge?.ackTestRun === "function") {
      void Promise.resolve(
        hud.bridge.ackTestRun({
          mtime: prevMeta.mtime,
          test_run_id: prevMeta.test_run_id ?? prevMeta.testRunId,
        })
      ).catch(() => {});
    }
    return dismissed;
  }

  static _collectLiveComposerChipLabels(doc, rt = null) {
    if (typeof rt?.collectAttachmentChipEntries === "function") {
      const tray = rt.collectAttachmentChipEntries();
      if (Array.isArray(tray?.entries) && tray.entries.length > 0) return tray.entries;
    }
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    const chipSel = "uploader-file-preview, xap-file-upload-preview, audio-preview, media-preview, mat-chip, mat-chip-row, .file-preview-chip, [data-composer-chip], [data-file-name], " + REMOVE_BTN_SEL;
    const roots = Array.from(doc.querySelectorAll(COMPOSER_ROOT_SEL));
    const labels = [];
    for (const root of roots.length > 0 ? roots : [doc]) {
      if (typeof root?.querySelectorAll !== "function") continue;
      for (const el of Array.from(root.querySelectorAll(chipSel))) {
        if (el?.closest?.(EXCLUDED_ANCESTOR_SEL)) continue;
        const raw = [el.getAttribute?.("data-file-name"), el.getAttribute?.("data-composer-chip"), el.getAttribute?.("aria-label"), el.getAttribute?.("title"), el.textContent]
          .filter(Boolean).join(" ").replace(/(\.\.\.|\u2026)([A-Z]{2,8})(?=\s|$)/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase();
        if (raw && !labels.includes(raw)) labels.push(raw);
      }
    }
    return labels;
  }

  static _areAttachmentChipsSettled(hud, doc, opts = {}, errorText = "") {
    if (opts?.forceDismissStageErrors === true) return true;
    if (typeof opts?.missingChipCount === "number") return opts.missingChipCount <= 0;
    const ctrl = opts?.ctrl || opts?.sprintController || hud?.sprintController || null;
    const explicitSpecs = Array.isArray(opts?.expectedSpecs) ? opts.expectedSpecs : (Array.isArray(opts?.fileSpecs) ? opts.fileSpecs : (Array.isArray(opts?.expectedFiles) ? opts.expectedFiles : null));
    const ctrlSpecs = !explicitSpecs ? (ctrl?.state?.pendingOutbound?.fileSpecs || ctrl?.state?.lastOutbound?.fileSpecs || null) : null;
    let specs = explicitSpecs || (Array.isArray(ctrlSpecs) && ctrlSpecs.length > 0 ? ctrlSpecs : null);
    if ((!specs || specs.length === 0) && errorText) {
      const mVerify = errorText.match(/Could not verify \(([^)]+)\)/i) || errorText.match(/stage failed \(([^)+]+)(?:\s+\+\d+\s+more)?\):/i);
      const parsed = mVerify ? mVerify[1].split(",").map((s) => s.trim()).filter((s) => s && !/^chip count\b/i.test(s)) : [];
      if (parsed.length > 0) specs = parsed;
    }
    const rt = opts?.runtime || doc?.defaultView?.__WMC_GEMINI_RUNTIME__ || null;
    if (!specs || specs.length === 0) {
      return !opts?.requireMountedChips || SprintRecoveryCleaner._collectLiveComposerChipLabels(doc, rt).length > 0;
    }
    if (typeof rt?.findMissingFilesInDom === "function") return rt.findMissingFilesInDom(specs).length === 0;
    const chipLabels = SprintRecoveryCleaner._collectLiveComposerChipLabels(doc, rt);
    return chipLabels.length > 0 && GeminiComposerUploader.findMissingSpecsAgainstChips(specs, chipLabels).length === 0;
  }

  /** Dismiss failed-test, abort, quota, and settled attachment error surfaces. */
  static dismissErrorAndTestToasts(hud, opts = {}) {
    let count = 0;
    if (SprintRecoveryCleaner.dismissTestFailureToast(hud, opts)) count += 1;
    if (hud?.els?.abortToast) {
      if (hud._activeAbortKey) hud._dismissedAbortTurnKey = hud._activeAbortKey;
      hud._activeAbortTurn = null;
      hud.els.abortToast.classList?.remove?.("visible");
      count += 1;
    }
    if (typeof hud?.hideQuotaOverrideToast === "function") hud.hideQuotaOverrideToast();
    else hud?.els?.quotaToast?.classList?.remove?.("visible");
    const doc = opts?.doc || hud?.doc || null;
    const bId = ["wmc", "gemx", "stage", "error", "banner"].join("-");
    const stageBanner = doc?.getElementById?.(bId) || doc?.querySelector?.("#" + bId) || Array.from(doc?.body?.children || []).find((c) => c?.id === bId) || null;
    const notice = hud?.els?.noticeToast || hud?.els?.notice || null;
    const noticeTxt = String(notice?.textContent || hud?.lastNoticeMessage || ""), bannerTxt = String(stageBanner?.textContent || "");
    const attachRe = /ATTACHMENT_FAILED|stage failed|Could not verify\b|prompt tray/i;
    const isAttachNotice = attachRe.test(noticeTxt), hasStageSurface = Boolean(isAttachNotice || stageBanner);
    const chipsSettled = hasStageSurface ? SprintRecoveryCleaner._areAttachmentChipsSettled(hud, doc, opts, `${noticeTxt} ${bannerTxt}`) : true;
    const noticeVis = !notice?.classList?.contains || notice.classList.contains("visible");
    const isErrNotice = Boolean(opts?.includeNotice || notice?.classList?.contains?.("error") || notice?.classList?.contains?.("danger") || isAttachNotice);
    if (notice && isErrNotice && (!isAttachNotice || chipsSettled)) {
      if (noticeVis || opts?.includeNotice || isAttachNotice) count += 1;
      notice.classList?.remove?.("visible");
      hud?.hideNotice?.();
    }
    if (stageBanner && chipsSettled) { stageBanner.remove?.(); count += 1; }
    const sel = Number(opts?.turnNumber) > 0 && opts?.allRecoveryBanners === false ? `[data-gemx-recovery="turn-${Number(opts.turnNumber)}"]` : '[data-gemx-recovery^="turn-"]';
    for (const el of typeof doc?.querySelectorAll === "function" ? Array.from(doc.querySelectorAll(sel)) : []) { el.remove?.(); count += 1; }
    return count;
  }

  /** Clear pendingOutbound, stale draft/chips, and toasts pre-resume. */
  static clearBeforeManualResume(ctx = {}) {
    const ctrl = ctx.ctrl || ctx.sprintController || ctx.hud?.sprintController || null;
    const hud = ctx.hud || ctrl?.hud || null, tracker = ctx.tracker || hud?.recoveryTracker || ctrl?.recoveryTracker || null;
    const injector = ctx.injector || hud?.injector || ctrl?.injector || null, doc = ctx.doc || hud?.doc || ctrl?.doc || null;
    const anchor = hud || ctrl || tracker, prov = StagedDraftRevoker.getAutoStagedDraft(anchor, { hud, ctrl, tracker });
    const pendingPrompt = ctrl?.state?.pendingOutbound?.prompt || "";
    const editor = doc ? ComposerDomStamper.findComposerEditor(doc) : null, rawText = SprintRecoveryCleaner._readEditorRawText(editor);
    const hasNorm = Boolean(StagedDraftRevoker.normalizePromptForHash(rawText));
    let composerCleared = false, preservedHumanText = false;
    if (editor && hasNorm) {
      if (ctx.preserveHumanDraft === false || SprintRecoveryCleaner.isMachineStagedDraft(rawText, { doc, editor, prov, pendingPrompt, ctrl })) {
        ComposerDomStamper.replaceStagedComposerDom(doc, "");
        if (StagedDraftRevoker.normalizePromptForHash(SprintRecoveryCleaner._readEditorRawText(editor))) {
          try { editor.innerHTML = ""; } catch (_) {}
          editor.textContent = "";
          if ("innerText" in editor) editor.innerText = "";
          if ("value" in editor) editor.value = "";
        }
        composerCleared = true;
      } else preservedHumanText = true;
    }
    const removedChips = preservedHumanText ? [] : SprintRecoveryCleaner.removeAllComposerChips(doc, { injector });
    if (ctrl?.state) {
      Object.assign(ctrl.state, { pendingOutbound: null, stagedBySprintInComposer: null, lastStagedPromptHeader: null, streamRetryCount: 0, missingFilesPromptCount: 0 });
      ctrl._persistState?.();
    }
    if (anchor) StagedDraftRevoker.clearProvenance(anchor, { hud, ctrl, tracker });
    const toastsDismissed = SprintRecoveryCleaner.dismissErrorAndTestToasts(hud, {
      doc, turnNumber: ctx.turnNumber ?? ctx.block?.turnNumber ?? prov?.autoStagedForTurn ?? null,
      ackServer: Boolean(ctx.ackServer), forceDismissStageErrors: true, force: ctx.force !== false,
    });
    return { pendingCleared: true, composerCleared, preservedHumanText, removedChips, toastsDismissed };
  }

  /** Clear stale repair or retry pendingOutbound on valid READ/PROBE. */
  static clearStalePendingOnDiscovery(ctrl, captureBlocks = [], opts = {}) {
    const blocks = Array.isArray(captureBlocks) ? captureBlocks : [];
    const hasValidDiscovery = blocks.some((b) => {
      if (!b || !b.isCaptureBlock || b.allTagsClosed === false) return false;
      const ch = Array.isArray(b.channels) ? b.channels : [];
      return Boolean(b.hasReadBlock || b.isProbeBlock || ch.includes("READ") || ch.includes("PROBE"));
    });
    if (!hasValidDiscovery) return { cleared: false, clearedKind: null };

    const pendingKind = String(ctrl?.state?.pendingOutbound?.outboundKind || "");
    const prov = StagedDraftRevoker.getAutoStagedDraft(ctrl || opts.hud);
    const provReason = String(prov?.autoStagedReason || "");
    const matchedKind = STALE_PRE_DISCOVERY_KIND_RE.test(pendingKind)
      ? pendingKind
      : STALE_PRE_DISCOVERY_KIND_RE.test(provReason)
      ? provReason
      : "";
    if (!matchedKind) return { cleared: false, clearedKind: null };

    const cleanRes = SprintRecoveryCleaner.clearBeforeManualResume({
      ctrl,
      hud: opts.hud || ctrl?.hud || null,
      doc: opts.doc || ctrl?.doc || null,
      injector: opts.injector || ctrl?.injector || null,
    });
    return { cleared: true, clearedKind: matchedKind, ...cleanRes };
  }

  /** Record monotonic ingest_seq/test_run_id and flag stale test runs. */
  static recordAndCheckTestWatermark(stateHost, payload = {}, opts = {}) {
    const kind = String(opts.kind || "test");
    const src = payload && typeof payload === "object" ? payload : {};
    if (kind === "ingest") {
      const ingSeq = Math.max(0, Math.trunc(Number(src.ingest_seq ?? src.data?.ingest_seq) || 0));
      const tRes = src.test_result ?? src.data?.test_result ?? null;
      const runId = Math.max(
        0,
        Math.trunc(Number(src.test_run_id ?? src.data?.test_run_id ?? tRes?.test_run_id ?? tRes?.meta?.test_run_id) || 0)
      );
      if (stateHost && typeof stateHost === "object") {
        if (ingSeq > (Number(stateHost.lastIngestSeq) || 0)) stateHost.lastIngestSeq = ingSeq;
        if (runId > (Number(stateHost.lastTestRunId) || 0)) stateHost.lastTestRunId = runId;
      }
      return { stale: false, reason: null, ingestSeq: ingSeq, testRunId: runId };
    }

    const tRes = src.test_result && typeof src.test_result === "object" ? src.test_result : src;
    const meta = tRes.meta && typeof tRes.meta === "object" ? tRes.meta : src.meta || {};
    const runId = Math.max(
      0,
      Math.trunc(Number(src.test_run_id ?? tRes.test_run_id ?? meta.test_run_id) || 0)
    );
    const rawRunIngest = src.ingest_seq ?? tRes.ingest_seq ?? meta.ingest_seq;
    const hasRunIngest = rawRunIngest !== undefined && rawRunIngest !== null && Number.isFinite(Number(rawRunIngest));
    const runIngestSeq = hasRunIngest ? Math.max(0, Math.trunc(Number(rawRunIngest))) : null;
    const latestIngestSeq = Math.max(
      Number(stateHost?.lastIngestSeq) || 0,
      Number(src.current_ingest_seq) || 0,
      Number(opts.currentIngestSeq) || 0
    );
    const knownRunId = Number(stateHost?.lastTestRunId) || 0;

    let stale = false;
    let reason = null;
    if (runId > 0 && knownRunId > 0 && runId < knownRunId) {
      stale = true;
      reason = "older_test_run_id";
    } else if (opts.rejectDuplicateRunId && runId > 0 && runId === knownRunId) {
      stale = true;
      reason = "duplicate_test_run_id";
    } else if (runIngestSeq !== null && latestIngestSeq > 0 && runIngestSeq < latestIngestSeq) {
      stale = true;
      reason = "superseded_by_newer_ingest";
    }

    if (!stale && opts.advance !== false && stateHost && typeof stateHost === "object") {
      if (runId > knownRunId) stateHost.lastTestRunId = runId;
      if (runIngestSeq !== null && runIngestSeq > (Number(stateHost.lastIngestSeq) || 0)) {
        stateHost.lastIngestSeq = runIngestSeq;
      }
      if (latestIngestSeq > (Number(stateHost.lastIngestSeq) || 0)) {
        stateHost.lastIngestSeq = latestIngestSeq;
      }
    }
    return { stale, reason, testRunId: runId, ingestSeq: runIngestSeq ?? 0, latestIngestSeq };
  }

  static _isLateTurnActiveOrMounted(ctrl, poll = null, baselineWatermark = 0, hasBaseline = false) {
    const hasRollback = Boolean(
      poll?.uploadSessionErrorDetected || poll?.rateBurstDetected || poll?.quotaTierDetected ||
        poll?.quotaErrorDetected || poll?.streamErrorDetected || poll?.preMountRollback
    );
    const ps = String(poll?.pageState || "").toUpperCase();
    if (
      hasBaseline && !hasRollback && poll &&
      (poll.hasNewUserTurn || poll.hasNewModelTurn || poll.stopVisible ||
        poll.thinkingActive || poll.charVelocityActive || ps === "STREAMING" || ps === "THINKING")
    ) {
      return true;
    }
    try { ctrl?.onRefreshDom?.(); } catch (_) {}
    const turns = Array.isArray(ctrl?.getTurns?.()) ? ctrl.getTurns() : [];
    if (turns.some((t) => Boolean(t?.isStreaming))) return true;
    const maxDomTurn = turns.reduce((m, t) => Math.max(m, Number(t?.turnNumber) || 0), 0);
    return maxDomTurn > baselineWatermark;
  }

  static _cleanComposerOnLateTurnStream(ctrl, outboundRecord = {}) {
    const hud = ctrl?.hud || null;
    const doc = ctrl?.doc || hud?.doc || null;
    const injector = ctrl?.injector || hud?.injector || null;
    const prov = StagedDraftRevoker.getAutoStagedDraft(ctrl || hud, { hud, ctrl });
    const pendingPrompt = outboundRecord?.prompt || ctrl?.state?.pendingOutbound?.prompt || "";
    if (doc) {
      const editor = ComposerDomStamper.findComposerEditor(doc);
      const rawText = SprintRecoveryCleaner._readEditorRawText(editor);
      const hasNorm = Boolean(StagedDraftRevoker.normalizePromptForHash(rawText));
      const isHuman = Boolean(
        editor && hasNorm && !SprintRecoveryCleaner.isMachineStagedDraft(rawText, {
          doc, editor, prov, pendingPrompt, ctrl,
        })
      );
      if (!isHuman) {
        if (prov) {
          StagedDraftRevoker.clearAutoStagedComposerAndChips(doc, prov, {
            injector, ctrl, pendingPrompt,
          });
        } else {
          if (editor && hasNorm) {
            ComposerDomStamper.replaceStagedComposerDom(doc, "");
            if (StagedDraftRevoker.normalizePromptForHash(SprintRecoveryCleaner._readEditorRawText(editor))) {
              try { editor.innerHTML = ""; } catch (_) {}
              editor.textContent = "";
            }
          }
          SprintRecoveryCleaner.removeFailureLogComposerChips(doc, { injector });
        }
      }
    }
    if (ctrl?.state) {
      ctrl.state.pendingOutbound = null;
      ctrl.state.stagedBySprintInComposer = null;
    }
    if (prov) StagedDraftRevoker.clearProvenance(ctrl || hud, { hud, ctrl });
  }

  /** Guard transient send retries against >6s late DOM turn mounts while streaming. */
  static async retryTransientSendWithLateMountGuard(ctrl, outboundRecord = {}, initialRes = null, opts = {}) {
    const classifyFn =
      typeof opts.classifyFailureFn === "function"
        ? opts.classifyFailureFn
        : (r) => (!r || !r.ok || r.sent === false ? String(r?.statusCode || "SEND_ERROR") : null);
    const entryTurns = Array.isArray(ctrl?.getTurns?.()) ? ctrl.getTurns() : [];
    const entryMax = entryTurns.reduce((m, t) => Math.max(m, Number(t?.turnNumber) || 0), 0);
    const base = outboundRecord?.baseline || null;
    const hasBase = Boolean(base && typeof base === "object");
    const watermark = hasBase
      ? Math.max(Number(base?.userCount) || 0, Number(base?.modelCount) || 0)
      : entryMax;
    const errTxt = String(initialRes?.error || initialRes?.logMsg || "");
    const clickInFlight = Boolean(
      initialRes?.sendDispatched || /send click did not start|clicked send \d+ times/i.test(errTxt)
    );
    const stepMs = Math.max(1, Number(opts.retrySleepMs) || 2000);
    const pollOnce = async () => {
      if (!hasBase || typeof ctrl?._pollTurnStream !== "function") return null;
      try { return await ctrl._pollTurnStream(base); } catch (_) { return null; }
    };
    const verifiedLate = () => {
      SprintRecoveryCleaner._cleanComposerOnLateTurnStream(ctrl, outboundRecord);
      return { ok: true, sent: true, lateTurnMounted: true, statusCode: "VERIFIED", quotaDowngraded: false };
    };
    const latePolls = clickInFlight ? Math.max(3, Number(opts.lateMountPolls) || 4) : 0;
    for (let i = 0; i < latePolls && !ctrl?._pauseRequested; i += 1) {
      await ctrl._sleep(stepMs);
      if (ctrl?._pauseRequested) break;
      if (SprintRecoveryCleaner._isLateTurnActiveOrMounted(ctrl, await pollOnce(), watermark, hasBase)) {
        return verifiedLate();
      }
    }
    let lastRes = initialRes;
    for (let attempt = 1; attempt <= 2 && !ctrl?._pauseRequested; attempt += 1) {
      if (!clickInFlight || attempt > 1) {
        await ctrl._sleep(stepMs);
        if (ctrl?._pauseRequested) break;
      }
      let poll = await pollOnce();
      if (SprintRecoveryCleaner._isLateTurnActiveOrMounted(ctrl, poll, watermark, hasBase)) return verifiedLate();
      const ps = String(poll?.pageState || "").toUpperCase();
      if (poll && (poll.uploadInProgress || ps === "UPLOADING" || ps === "SUBMITTED_PRE_MOUNT")) {
        await ctrl._sleep(ctrl.editorBusyRetryDelayMs || 1200);
        if (ctrl?._pauseRequested) break;
        poll = await pollOnce();
        if (SprintRecoveryCleaner._isLateTurnActiveOrMounted(ctrl, poll, watermark, hasBase)) return verifiedLate();
      }
      let nextRes = null;
      try { nextRes = await ctrl._dispatchRawStageAndSend(outboundRecord); } catch (err) {
        nextRes = { ok: false, sent: false, statusCode: "SEND_ERROR", error: err?.message || String(err) };
      }
      if (nextRes === undefined) return lastRes;
      if (nextRes?.lateTurnMounted) return verifiedLate();
      lastRes = nextRes;
      const kind = !nextRes || !nextRes.ok || nextRes.sent === false ? classifyFn(nextRes) : null;
      if (kind === "EDITOR_BUSY" && !ctrl?._pauseRequested) {
        if (SprintRecoveryCleaner._isLateTurnActiveOrMounted(ctrl, await pollOnce(), watermark, hasBase)) {
          return verifiedLate();
        }
        lastRes = await ctrl._retryStageWhileEditorBusy(outboundRecord, nextRes);
        const postKind = !lastRes || !lastRes.ok || !lastRes.sent ? classifyFn(lastRes) : null;
        if (postKind !== "SEND_ERROR") return lastRes;
      } else if (kind !== "SEND_ERROR") {
        return lastRes;
      }
    }
    return lastRes;
  }
}
