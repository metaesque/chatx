// In-memory machine-staged error draft provenance tracker and self-healing
// Quill composer, diagnostic chip, and retry/pause banner revoker for GemX.

import { GeminiComposerUploader } from "../core/chromex/GeminiComposerUploader.js";
import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { FailureLogDeduplicator } from "./FailureLogDeduplicator.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const TRAILING_KV_LINE_RE = /\n*\[WMC-(?:KV(?:-PAD)?|BLOCK-RECEIPTS)\b[^\n]*\]\s*$/i;
const BULLET_LEAD_RE = /^[ \t]*[-*+][ \t]+/gm;
const EXCLUDED_ANCESTOR_SEL =
  "user-query, model-response, message-content, #wmc-gemx-root, [data-gemx-injected]";
const REMOVE_BTN_SEL =
  'button[aria-label*="Remove" i], button[aria-label*="Delete" i], ' +
  'button[aria-label*="Cancel" i], button[matChipRemove], ' +
  '.remove-button, [data-test-id*="remove" i], [data-test-id*="cancel" i], [data-chip-remove]';
const COMPOSER_ROOT_SEL =
  "rich-textarea, .input-area, .input-area-container, .uploader-file-preview-container, [data-composer-tray]";

const HEALABLE_PAUSE_STATUSES = new Set([
  "PAUSED",
  "PAUSED_STREAM_ERROR",
  "PAUSED_INCOMPLETE_FILES",
  "PAUSED_MISSING_FILES",
]);

/** Tracks machine-staged error drafts in memory and revokes stale drafts/chips. */
export class StagedDraftRevoker {
  /** Normalize composer text across Quill bullets, gear tags, and KV trailers. */
  static normalizePromptForHash(rawText = "") {
    let text = String(rawText || "").replace(ZERO_WIDTH_RE, "").replace(/\r\n?/g, "\n").trim();
    if (!text) return "";
    while (TRAILING_KV_LINE_RE.test(text)) {
      text = text.replace(TRAILING_KV_LINE_RE, "").trim();
    }
    text = GemxConfig.stripLeadingGearTag(text).replace(BULLET_LEAD_RE, "- ");
    return text.replace(/\s+/g, " ").trim();
  }

  /** Compute an 8-hex FNV-1a digest over normalized machine-staged prompt text. */
  static computePromptHash(rawText = "") {
    const norm = StagedDraftRevoker.normalizePromptForHash(rawText);
    return norm ? GemxConfig.fnv1aHex(norm) : "";
  }

  /** Extract deduplicated safe upload chip names from staged fileSpecs. */
  static extractChipNames(fileSpecs = []) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(fileSpecs) ? fileSpecs : []) {
      const raw =
        typeof item === "string"
          ? item
          : item && typeof item === "object"
          ? item.uploadName || item.upload_name || item.safeName || item.name || ""
          : "";
      const safe = GeminiComposerUploader.toSafeUploadName(String(raw || "").trim());
      const key = safe.toLowerCase();
      if (!safe || seen.has(key)) continue;
      seen.add(key);
      out.push(safe);
    }
    return out;
  }

  static _collectPeers(target, opts = {}) {
    const peers = [];
    const add = (obj) => {
      if (obj && typeof obj === "object" && !peers.includes(obj)) peers.push(obj);
    };
    add(target);
    add(opts?.hud);
    add(opts?.ctrl);
    add(opts?.sprintController);
    add(opts?.tracker);
    for (const base of peers.slice()) {
      add(base.hud);
      add(base.sprintController);
      add(base.recoveryTracker);
    }
    return peers;
  }

  /** Tag a machine-staged retry, incomplete-batch, or repair draft in memory. */
  static recordAutoStagedDraft(target, opts = {}) {
    if (!target || typeof target !== "object" || opts?.isHumanTyped === true) return null;
    const turnNum = Math.max(0, Math.trunc(Number(opts.turnNumber ?? opts.autoStagedForTurn) || 0));
    const hash = StagedDraftRevoker.computePromptHash(opts.promptText ?? opts.prompt ?? "");
    if (turnNum <= 0 || !hash) return null;
    const chipNames = StagedDraftRevoker.extractChipNames(opts.chipNames || opts.fileSpecs || []);
    const reason = String(opts.reason || opts.autoStagedReason || "auto_retry").trim() || "auto_retry";
    const prov = {
      autoStagedForTurn: turnNum,
      autoStagedReason: reason,
      autoStagedPromptHash: hash,
      autoStagedChipNames: chipNames,
    };
    for (const peer of StagedDraftRevoker._collectPeers(target, opts)) {
      peer._autoStagedDraftProvenance = {
        ...prov,
        autoStagedChipNames: chipNames.slice(),
      };
    }
    return prov;
  }

  /** Read active in-memory machine-staged draft provenance from target or peers. */
  static getAutoStagedDraft(target, opts = {}) {
    for (const peer of StagedDraftRevoker._collectPeers(target, opts)) {
      const p = peer._autoStagedDraftProvenance;
      if (p && typeof p === "object" && Number(p.autoStagedForTurn) > 0 && p.autoStagedPromptHash) {
        return {
          autoStagedForTurn: Number(p.autoStagedForTurn),
          autoStagedReason: String(p.autoStagedReason || "auto_retry"),
          autoStagedPromptHash: String(p.autoStagedPromptHash),
          autoStagedChipNames: Array.isArray(p.autoStagedChipNames)
            ? p.autoStagedChipNames.slice()
            : [],
        };
      }
    }
    return null;
  }

  /** Clear in-memory machine-staged draft provenance across target and peers. */
  static clearProvenance(target, opts = {}) {
    let hadAny = false;
    for (const peer of StagedDraftRevoker._collectPeers(target, opts)) {
      if (peer._autoStagedDraftProvenance) hadAny = true;
      peer._autoStagedDraftProvenance = null;
    }
    return hadAny;
  }

  static _readEditorText(editor) {
    if (!editor) return "";
    const serialized = ComposerDomStamper.serializeEditorMarkdown(editor);
    if (serialized) return serialized;
    return String(editor.innerText ?? editor.textContent ?? editor.value ?? "");
  }

  /** Return true when live Quill composer text matches autoStagedPromptHash. */
  static doesComposerMatchProvenance(doc, prov) {
    if (!doc || !prov || !prov.autoStagedPromptHash) return false;
    const editor = ComposerDomStamper.findComposerEditor(doc);
    if (!editor) return false;
    const curHash = StagedDraftRevoker.computePromptHash(StagedDraftRevoker._readEditorText(editor));
    return Boolean(curHash && curHash === prov.autoStagedPromptHash);
  }

  static _isInsideExcludedSubtree(node) {
    if (!node) return false;
    if (typeof node.closest === "function" && node.closest(EXCLUDED_ANCESTOR_SEL)) return true;
    for (let cur = node; cur; cur = cur.parentElement || cur.parentNode) {
      const tag = String(cur.tagName || "").toLowerCase();
      if (tag === "user-query" || tag === "model-response" || tag === "message-content") return true;
      if (cur.id === "wmc-gemx-root" || cur.getAttribute?.("data-gemx-injected") === "1") return true;
    }
    return false;
  }

  static _matchesTargetChips(rawLabel = "", chipNames = []) {
    const clean = String(rawLabel || "").trim();
    if (!clean) return false;
    return chipNames.some((specName) => GeminiComposerUploader.doesChipEntryMatchSpec(clean, specName));
  }

  static _removeMatchingComposerChips(doc, chipNames = [], seenBtns = null) {
    if (!doc || typeof doc.querySelectorAll !== "function" || chipNames.length === 0) return [];
    const removed = [];
    const roots = Array.from(doc.querySelectorAll(COMPOSER_ROOT_SEL));
    const scopes = roots.length > 0 ? roots : [doc];
    const visitedBtns = seenBtns instanceof Set ? seenBtns : new Set();
    const cleanFallbackLabel = (raw) =>
      String(raw || "")
        .replace(/^(?:remove|delete|cancel|unattach)\s+(?:file|audio|media|attachment)?\s*/i, "")
        .trim();

    for (const scope of scopes) {
      if (typeof scope?.querySelectorAll !== "function") continue;
      for (const btn of Array.from(scope.querySelectorAll(REMOVE_BTN_SEL))) {
        if (!btn || visitedBtns.has(btn) || StagedDraftRevoker._isInsideExcludedSubtree(btn)) continue;
        let chipEl = btn;
        let cur = btn.parentElement || btn.parentNode;
        for (let depth = 0; cur && depth < 4; depth += 1) {
          const btnCount =
            typeof cur.querySelectorAll === "function" ? cur.querySelectorAll(REMOVE_BTN_SEL).length : 1;
          if (btnCount > 1) break;
          chipEl = cur;
          cur = cur.parentElement || cur.parentNode;
        }
        const label = [
          chipEl.getAttribute?.("data-composer-chip"),
          chipEl.getAttribute?.("title"),
          chipEl.getAttribute?.("aria-label"),
          btn.getAttribute?.("aria-label"),
          chipEl.textContent,
        ]
          .filter(Boolean)
          .join(" ");
        if (StagedDraftRevoker._matchesTargetChips(label, chipNames)) {
          visitedBtns.add(btn);
          btn.click?.();
          const name =
            String(chipEl.getAttribute?.("data-composer-chip") || chipEl.textContent || "").trim() ||
            cleanFallbackLabel(
              chipEl.getAttribute?.("title") ||
                chipEl.getAttribute?.("aria-label") ||
                btn.getAttribute?.("aria-label")
            );
          if (name) removed.push(name);
        }
      }
      for (const mockChip of Array.from(scope.querySelectorAll("[data-composer-chip]"))) {
        if (!mockChip || StagedDraftRevoker._isInsideExcludedSubtree(mockChip)) continue;
        const hasBtn =
          typeof mockChip.querySelector === "function" && Boolean(mockChip.querySelector(REMOVE_BTN_SEL));
        if (hasBtn) continue;
        const lbl = mockChip.getAttribute?.("data-composer-chip") || mockChip.textContent || "";
        if (StagedDraftRevoker._matchesTargetChips(lbl, chipNames)) {
          mockChip.remove?.();
          removed.push(String(lbl).trim());
        }
      }
    }
    return removed;
  }

  /** Clear matching machine-staged Quill text and remove auto-staged tray chips. */
  static clearAutoStagedComposerAndChips(doc, prov, opts = {}) {
    if (!doc || !prov) {
      return { composerCleared: false, preservedHumanText: false, removedChips: [] };
    }
    const editor = ComposerDomStamper.findComposerEditor(doc);
    let composerCleared = false;
    let preservedHumanText = false;
    if (editor) {
      const rawText = StagedDraftRevoker._readEditorText(editor);
      const curNorm = StagedDraftRevoker.normalizePromptForHash(rawText);
      if (curNorm) {
        const curHash = GemxConfig.fnv1aHex(curNorm);
        const pendHash = opts?.pendingPrompt ? StagedDraftRevoker.computePromptHash(opts.pendingPrompt) : "";
        if (curHash === prov.autoStagedPromptHash || (pendHash && curHash === pendHash)) {
          ComposerDomStamper.replaceStagedComposerDom(doc, "");
          if (StagedDraftRevoker.normalizePromptForHash(StagedDraftRevoker._readEditorText(editor))) {
            editor.innerHTML = "";
            editor.textContent = "";
            if ("value" in editor) editor.value = "";
          }
          composerCleared = true;
        } else {
          preservedHumanText = true;
        }
      }
    }
    let removedChips = [];
    if (!preservedHumanText) {
      const clickedBtns = new Set();
      if (Array.isArray(prov.autoStagedChipNames) && prov.autoStagedChipNames.length > 0) {
        removedChips = StagedDraftRevoker._removeMatchingComposerChips(
          doc,
          prov.autoStagedChipNames,
          clickedBtns
        );
      }
      const failChips = SprintRecoveryCleaner.removeFailureLogComposerChips(doc, {
        injector: opts?.injector,
        excludeNames: removedChips,
        seenBtns: clickedBtns,
      });
      for (const ch of failChips) {
        if (!removedChips.includes(ch)) removedChips.push(ch);
      }
      if (opts?.injector && (composerCleared || removedChips.length > 0)) {
        FailureLogDeduplicator.clearComposerStagedSpecs(opts.injector);
      }
    }
    return { composerCleared, preservedHumanText, removedChips };
  }

  /** Return true when turn holds a closed, unapplied Mode B capture block. */
  static hasValidUnappliedBlockForTurn(turn, appliedIds = null, opts = {}) {
    if (!turn || typeof turn !== "object" || turn.isStreaming) return false;
    const isApplied = (bid) =>
      Boolean(
        bid &&
          ((appliedIds && typeof appliedIds.has === "function" && appliedIds.has(bid)) ||
            (typeof opts?.hasAppliedFn === "function" && opts.hasAppliedFn(bid)))
      );
    return (Array.isArray(turn.captureBlocks) ? turn.captureBlocks : []).some(
      (b) =>
        b &&
        b.isCaptureBlock &&
        b.allTagsClosed !== false &&
        !isApplied(b.blockId) &&
        (!opts?.excludeSprintOnly || !b.isSprintOnlyBlock)
    );
  }

  static _clearStaleErrorBanners({
    doc, hud, turns = [], turn, targetTurnNum, resolvedTurnNum = targetTurnNum,
    prov, trigger = "dom_mount", ackServer = false,
  }) {
    let cleared = 0;
    const minTurn = Math.max(1, Number(targetTurnNum) || 1);
    const maxTurn = Math.max(minTurn, Number(resolvedTurnNum) || minTurn);
    const roots = [turn?.responseEl];
    for (const t of Array.isArray(turns) ? turns : []) {
      const tn = Number(t?.turnNumber) || 0;
      if (tn >= minTurn && tn <= maxTurn && t?.responseEl && !roots.includes(t.responseEl)) {
        roots.push(t.responseEl);
      }
      if (tn >= minTurn && tn <= maxTurn && t?.failureVerdict?.isFailed && !t.explicitErrorText) {
        t.failureVerdict = { isFailed: false, reasonCode: null, reasonLabel: null, snapshot: t.failureVerdict.snapshot || null };
      }
    }
    roots.push(doc);
    for (let tn = minTurn; tn <= maxTurn; tn += 1) {
      const sel = `[data-gemx-recovery="turn-${tn}"]`;
      for (const root of roots) {
        if (typeof root?.querySelectorAll === "function") {
          for (const el of Array.from(root.querySelectorAll(sel))) { el.remove?.(); cleared += 1; }
        } else if (typeof root?.querySelector === "function") {
          const el = root.querySelector(sel);
          if (el) { el.remove?.(); cleared += 1; }
        }
      }
    }
    if (turn?.failureVerdict?.isFailed && !turn.explicitErrorText) {
      turn.failureVerdict = { isFailed: false, reasonCode: null, reasonLabel: null, snapshot: turn.failureVerdict.snapshot || null };
    }
    if (trigger !== "dom_mount") {
      cleared += SprintRecoveryCleaner.dismissErrorAndTestToasts(hud, {
        doc, turnNumber: maxTurn, allRecoveryBanners: true, ackServer,
      });
      return cleared;
    }
    if (hud?.els?.abortToast && (!hud._activeAbortTurn || Number(hud._activeAbortTurn.turnNumber) <= maxTurn)) {
      if (hud._activeAbortKey) hud._dismissedAbortTurnKey = hud._activeAbortKey;
      hud._activeAbortTurn = null;
      hud.els.abortToast.classList?.remove?.("visible");
      cleared += 1;
    }
    if (SprintRecoveryCleaner.dismissTestFailureToast(hud, { ackServer })) {
      cleared += 1;
    }
    return cleared;
  }

  static _healControllerAndResumeYolo(ctrl, prov, trigger, ctx = {}) {
    if (!ctrl || !ctrl.state) return false;
    ctrl.state.pendingOutbound = null;
    ctrl.state.stagedBySprintInComposer = null;
    if (prov.autoStagedReason === "stream_retry") ctrl.state.streamRetryCount = 0;
    if (prov.autoStagedReason === "incomplete_batch" || prov.autoStagedReason === "missing_files") {
      ctrl.state.missingFilesPromptCount = 0;
    }
    ctrl._persistState?.();
    if (
      trigger !== "dom_mount" ||
      ctx.autoResumeYolo === false ||
      !ctrl.hasPlanOrSeed?.() ||
      ctrl._loopRunning ||
      !HEALABLE_PAUSE_STATUSES.has(String(ctrl.state.status || ""))
    ) {
      return false;
    }
    if (ctrl.state.autonomyMode === "manual") {
      ctrl.state.statusDetail = "Valid Mode B block mounted — click Apply & Test or Resume.";
      ctrl._persistState?.();
      ctrl._emitStateChange?.();
      return false;
    }
    if (typeof ctx.onResumeYolo === "function") {
      ctx.onResumeYolo(ctrl, prov);
      return true;
    }
    if (typeof ctrl.resumeSprint === "function") {
      void Promise.resolve(ctrl.resumeSprint()).catch(() => {});
      return true;
    }
    return false;
  }

  /** Wipe stale machine-staged composer text, chips, and toasts on manual fix. */
  static revokeOnManualResolution(ctx = {}) {
    const ctrl = ctx.ctrl || ctx.sprintController || ctx.hud?.sprintController || null;
    const hud = ctx.hud || ctrl?.hud || null;
    const tracker = ctx.tracker || hud?.recoveryTracker || ctrl?.recoveryTracker || null;
    const injector = ctx.injector || hud?.injector || ctrl?.injector || null;
    const doc = ctx.doc || hud?.doc || ctrl?.doc || null;
    const anchor = hud || ctrl || tracker;
    const prov = StagedDraftRevoker.getAutoStagedDraft(anchor, { hud, ctrl, tracker });
    const turnNumber = Number(
      ctx.turnNumber ?? ctx.block?.turnNumber ?? ctx.turn?.turnNumber ?? prov?.autoStagedForTurn ?? 0
    );
    const minTurn = Math.max(1, Number(ctx.minTurnNumber ?? prov?.autoStagedForTurn ?? turnNumber) || 1);
    const hadState = Boolean(
      prov || ctrl?.state?.pendingOutbound || ctrl?.state?.stagedBySprintInComposer || hud?.pendingFailedTestMeta
    );
    const cleanRes = SprintRecoveryCleaner.clearBeforeManualResume({
      ...ctx, ctrl, hud, tracker, injector, doc,
      turnNumber: turnNumber > 0 ? turnNumber : null,
      ackServer: ctx.ackServer !== false,
    });
    const turns = Array.isArray(ctx.turns) ? ctx.turns : Array.isArray(hud?.turns) ? hud.turns : ctrl?.getTurns?.() || [];
    const maxTurn = Math.max(minTurn, turnNumber);
    for (const cand of [ctx.turn, ...turns]) {
      const tn = Number(cand?.turnNumber) || 0;
      if (cand?.failureVerdict?.isFailed && !cand.explicitErrorText && (cand === ctx.turn || (turnNumber > 0 && tn >= minTurn && tn <= maxTurn))) {
        cand.failureVerdict = { isFailed: false, reasonCode: null, reasonLabel: null, snapshot: cand.failureVerdict.snapshot || null };
      }
    }
    const revoked = Boolean(
      hadState || cleanRes.composerCleared || cleanRes.removedChips.length > 0 || cleanRes.toastsDismissed > 0
    );
    return {
      revoked,
      turnNumber,
      reason: prov?.autoStagedReason || (revoked ? "manual_resolution" : "no_provenance"),
      composerCleared: cleanRes.composerCleared,
      preservedHumanText: cleanRes.preservedHumanText,
      removedChips: cleanRes.removedChips,
      bannersCleared: cleanRes.toastsDismissed,
      toastsDismissed: cleanRes.toastsDismissed,
      yoloResumed: false,
    };
  }

  /** Wipe pendingOutbound, stale draft/chips, and error toasts pre-resume. */
  static revokeForManualResolution(ctx = {}) {
    const cleanRes = SprintRecoveryCleaner.clearBeforeManualResume(ctx);
    return {
      revoked: true,
      reason: "manual_resolution",
      ...cleanRes,
      bannersCleared: cleanRes.toastsDismissed,
      yoloResumed: false,
    };
  }

  static _findValidCrossTurn(ctx, turns, targetTurnNum, appliedSet, ctrl) {
    const candidates = [];
    if (ctx.turn && Number(ctx.turn.turnNumber) >= targetTurnNum) {
      candidates.push(ctx.turn);
    }
    const eligible = turns
      .filter((t) => Number(t?.turnNumber) >= targetTurnNum && t !== ctx.turn)
      .sort((a, b) => (Number(b?.turnNumber) || 0) - (Number(a?.turnNumber) || 0));
    candidates.push(...eligible);
    const opts = {
      excludeSprintOnly: Boolean(ctrl?.hasPlan?.()),
      hasAppliedFn: (bid) => Boolean(ctrl?._hasBlockApplied?.(bid)),
    };
    return candidates.find((t) => StagedDraftRevoker.hasValidUnappliedBlockForTurn(t, appliedSet, opts)) || null;
  }

  /** Revoke stale machine-staged draft, chips, and banners on valid block or apply. */
  static maybeRevokeOnValidTurnOrApply(ctx = {}) {
    const ctrl = ctx.ctrl || ctx.sprintController || ctx.hud?.sprintController || null;
    const hud = ctx.hud || ctrl?.hud || null;
    const tracker = ctx.tracker || hud?.recoveryTracker || ctrl?.recoveryTracker || null;
    const injector = ctx.injector || hud?.injector || ctrl?.injector || null;
    const doc = ctx.doc || hud?.doc || ctrl?.doc || null;
    const anchor = hud || ctrl || tracker;
    const trigger = String(ctx.trigger || "dom_mount");
    if (trigger === "manual_resolution" || trigger === "manual_apply" || ctx.manualResolution === true) {
      return StagedDraftRevoker.revokeOnManualResolution(ctx);
    }
    const prov = StagedDraftRevoker.getAutoStagedDraft(anchor, { hud, ctrl, tracker });
    if (!prov) {
      if (trigger === "apply_success") {
        const manualRes = StagedDraftRevoker.revokeOnManualResolution(ctx);
        return manualRes.revoked ? manualRes : { revoked: false, reason: "no_provenance" };
      }
      return { revoked: false, reason: "no_provenance" };
    }

    const targetTurnNum = prov.autoStagedForTurn;
    const turns = Array.isArray(ctx.turns) ? ctx.turns : Array.isArray(hud?.turns) ? hud.turns : ctrl?.getTurns?.() || [];
    const explicitTurn = Number(ctx.turnNumber ?? ctx.block?.turnNumber ?? ctx.turn?.turnNumber ?? 0);
    if (explicitTurn > 0 && explicitTurn < targetTurnNum) {
      return { revoked: false, reason: "turn_mismatch" };
    }
    if (trigger === "apply_success") {
      const effTurnNum = explicitTurn >= targetTurnNum ? explicitTurn : targetTurnNum;
      const matchedApplyTurn =
        (ctx.turn && Number(ctx.turn.turnNumber) >= targetTurnNum ? ctx.turn : null) ||
        turns.find((t) => Number(t?.turnNumber) === effTurnNum) ||
        turns.find((t) => Number(t?.turnNumber) === targetTurnNum) ||
        null;
      return StagedDraftRevoker.revokeOnManualResolution({
        ...ctx, turn: matchedApplyTurn, turnNumber: effTurnNum, minTurnNumber: targetTurnNum,
      });
    }

    const appliedSet = ctx.appliedIds || hud?.appliedBlockIds || ctrl?.appliedBlockIds || null;
    const validTurn = StagedDraftRevoker._findValidCrossTurn(ctx, turns, targetTurnNum, appliedSet, ctrl);
    if (!validTurn) return { revoked: false, reason: "no_valid_block" };

    const resolvedTurnNum = Number(validTurn.turnNumber) || targetTurnNum;
    const cleanRes = StagedDraftRevoker.clearAutoStagedComposerAndChips(doc, prov, {
      injector, ctrl, pendingPrompt: ctrl?.state?.pendingOutbound?.prompt || "",
    });
    const bannersCleared = StagedDraftRevoker._clearStaleErrorBanners({
      doc, hud, turns, turn: validTurn, targetTurnNum, resolvedTurnNum, prov, trigger, ackServer: Boolean(ctx.ackServer),
    });
    StagedDraftRevoker.clearProvenance(anchor, { hud, ctrl, tracker });
    const yoloResumed = StagedDraftRevoker._healControllerAndResumeYolo(ctrl, prov, trigger, ctx);
    return {
      revoked: true,
      turnNumber: resolvedTurnNum,
      reason: prov.autoStagedReason,
      ...cleanRes,
      bannersCleared,
      yoloResumed,
    };
  }
}
