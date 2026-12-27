/**
 * Collaborator for Mode B quarantine panels, 1-click Copy Error buttons,
 * Emacs jump actions, and capture-bar gate controls extracted from GemxHudView.
 */

import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { GemxConfig } from "./GemxConfig.js";
import { QuarantineRepairController } from "./QuarantineRepairController.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { StagedDraftRevoker } from "./StagedDraftRevoker.js";

/** Renders Mode B quarantine panels, error copy controls, and Emacs/promote actions. */
export class QuarantineView {
  /** Formats badge and per-file quarantine errors into clipboard-ready plaintext. */
  static formatErrorCopyText(blockState = {}, fallbackBadge = "") {
    const st = blockState && typeof blockState === "object" ? blockState : {};
    const head = String(fallbackBadge || st.badgeText || "").trim();
    const qErrors = Array.isArray(st.quarantineErrors) ? st.quarantineErrors : [];
    if (qErrors.length === 0) return head;
    const lines = qErrors.map((e) => {
      const loc = e?.jump_path || e?.rel_path || "raw_capture.txt";
      const ln = Number(e?.line) || 1;
      const msg = String(e?.message || "Validation error").trim();
      return `${loc}:${ln} - ${msg}`;
    });
    return head ? `${head}\n${lines.join("\n")}` : lines.join("\n");
  }

  /** Appends a 1-click 'Copy Error' button to containerEl when errorText is non-empty. */
  static appendCopyErrorButton(doc, containerEl, errorText, opts = {}) {
    if (!doc || !containerEl || typeof containerEl.appendChild !== "function") return null;
    const textVal = typeof errorText === "function" ? errorText : String(errorText || "").trim();
    if (!textVal) return null;
    const btn = SelectionGuard.createCopyErrorButton(doc, textVal, opts);
    if (btn) containerEl.appendChild(btn);
    return btn;
  }

  static _resolveDispatchedRepairPrompt(hud, block, opts, out) {
    const direct = String(out?.prompt || out?.repairPrompt || out?.draft || "").trim();
    if (direct) return direct;
    const editor = ComposerDomStamper.findComposerEditor(hud?.doc);
    if (editor) {
      const fromDom =
        ComposerDomStamper.serializeEditorMarkdown(editor) ||
        String(editor.innerText ?? editor.textContent ?? editor.value ?? "");
      if (fromDom.trim()) return fromDom.trim();
    }
    return QuarantineRepairController.buildModeBRepairPrompt({
      blockState: hud?.blockStates?.get?.(block?.blockId) || {},
      block,
      workspaceFiles: Array.isArray(hud?.workspaceFiles) ? hud.workspaceFiles : [],
      gear: opts?.gear || "MED",
    });
  }

  static async _autoUnpauseQuarantineSprint(hud, ctrl, block, opts, out, preBaseline) {
    const gear = String(
      opts?.gear || ctrl.getCurrentBatch?.()?.gear || ctrl.state?.pendingOutbound?.gear || "MED"
    )
      .trim()
      .toUpperCase();
    const promptText = QuarantineView._resolveDispatchedRepairPrompt(hud, block, opts, out);
    const fileSpecs = Array.isArray(out?.fileSpecs) ? out.fileSpecs : [];
    const baseline = out?.baseline || out?.relayRes?.baseline || preBaseline;
    const outboundCtx = {
      gear,
      prompt: String(promptText || ""),
      fileSpecs,
      outboundKind: "quarantine_repair",
      shouldSend: true,
      baseline,
    };
    if (block?.blockId) {
      if (!(ctrl._quarantinedBlockIds instanceof Set)) ctrl._quarantinedBlockIds = new Set();
      ctrl._quarantinedBlockIds.add(block.blockId);
    }
    ctrl._pauseRequested = false;
    if (ctrl._loopRunning) {
      ctrl._loopRunning = false;
      ctrl._activeLoopPromise = null;
    }
    Object.assign(ctrl.state, {
      inQuarantineRepair: true,
      in422QuarantineRepair: true,
      pendingBlockId: block?.blockId ?? ctrl.state.pendingBlockId ?? null,
      pendingOutbound: null,
      stagedBySprintInComposer: null,
      lastOutbound: {
        gear,
        prompt: outboundCtx.prompt,
        fileSpecs,
        outboundKind: "quarantine_repair",
      },
    });
    const streamSt = ctrl.constructor?.STATUS?.STREAMING || "STREAMING";
    const batchId = ctrl.getCurrentBatch?.()?.id || "repair";
    const detail = `Streaming [${gear}] quarantine repair for Batch ${batchId}…`;
    if (typeof ctrl._setStatus === "function") ctrl._setStatus(streamSt, detail);
    else Object.assign(ctrl.state, { status: streamSt, statusDetail: detail });
    ctrl._persistState?.();
    hud?._syncSprintHud?.();
    if (hud?.drawerMode === "sprint") hud?.renderDrawer?.();
    if (typeof ctrl._launchDriver === "function") {
      const waitStep = { type: "WAIT_STREAM", baseline, outboundCtx };
      void Promise.resolve(ctrl._launchDriver(waitStep)).catch((err) =>
        hud?.showNotice?.(`Quarantine stream error: ${err?.message || String(err)}`, true)
      );
    }
  }

  /** Formats 422 diagnostics + OO-HEADROOM contract and dispatches a fix turn. */
  static async sendErrorToFix(hud, block, opts = {}) {
    const ctrl = hud?.sprintController || null;
    const pqStatus = ctrl?.constructor?.STATUS?.PAUSED_QUARANTINE || "PAUSED_QUARANTINE";
    const wasPausedQuarantine = Boolean(ctrl?.state && ctrl.state.status === pqStatus);
    const effOpts =
      wasPausedQuarantine && !opts?.gear
        ? {
            ...opts,
            gear: ctrl.state.pendingOutbound?.gear || ctrl.getCurrentBatch?.()?.gear || "MED",
          }
        : opts;
    const preTurns = Array.isArray(hud?.turns) ? hud.turns : ctrl?.getTurns?.() || [];
    let preBaseline = { userCount: preTurns.length, modelCount: preTurns.length, ts: Date.now() };
    if (
      wasPausedQuarantine &&
      effOpts?.shouldSend !== false &&
      typeof ctrl?._captureTurnBaseline === "function"
    ) {
      try {
        const cap = await ctrl._captureTurnBaseline();
        if (cap && typeof cap === "object" && Number.isFinite(Number(cap.modelCount))) {
          preBaseline = cap;
        }
      } catch (_) {}
    }
    const out = await QuarantineRepairController.dispatchSendErrorToFix(hud, block, effOpts);
    const effTurn =
      Number(effOpts?.turnNumber ?? block?.turnNumber) ||
      (preTurns.length > 0 ? Number(preTurns[preTurns.length - 1]?.turnNumber) || 1 : 1);
    const stagedUnsent =
      effOpts?.shouldSend === false || out?.sent === false || out?.relayRes?.sent === false;
    const wasSent = Boolean(out?.ok && !stagedUnsent && (out?.sent ?? (effOpts?.shouldSend !== false)));
    if (out?.ok && !wasSent) {
      const promptText = QuarantineView._resolveDispatchedRepairPrompt(hud, block, effOpts, out);
      if (promptText) {
        StagedDraftRevoker.recordAutoStagedDraft(hud, {
          turnNumber: effTurn,
          reason: "quarantine_repair",
          promptText,
          fileSpecs: out.fileSpecs || [],
        });
      }
    } else if (out?.ok && wasSent) {
      StagedDraftRevoker.clearProvenance(hud);
      if (wasPausedQuarantine) {
        await QuarantineView._autoUnpauseQuarantineSprint(
          hud,
          ctrl,
          block,
          effOpts,
          out,
          preBaseline
        );
      }
    }
    return out;
  }

  /** Opens a workspace or quarantine error file in Emacs via POST /open-in-emacs. */
  static async openInEmacs(hud, relPath = null, line = 1, opts = {}) {
    if (!hud?.bridge || !hud.bridgeOnline || typeof hud.bridge.openInEmacs !== "function") {
      if (!opts?.silent) {
        hud?.showNotice?.("hodo bridge unavailable — cannot launch emacsclient.", true);
      }
      return { ok: false };
    }
    const res = await hud.bridge.openInEmacs({ relPath, line: Math.max(1, Number(line) || 1) });
    if (!res?.ok) {
      if (!opts?.silent) {
        hud.showNotice?.(`Open in Emacs failed: ${res?.error || "rejected"}`, true);
      }
      return { ok: false, error: res?.error };
    }
    if (!opts?.silent) {
      const shown = res.data?.rel_path || relPath || "ERRORS.txt";
      const ln = res.data?.line || line || 1;
      hud.showNotice?.(`📝 Opened in Emacs: ${shown}:${ln}`, false);
    }
    return { ok: true, data: res.data };
  }

  /** Validates and promotes repaired quarantine shard files via POST /apply-quarantine. */
  static async promoteQuarantine(hud, block, opts = {}) {
    const runTests = Boolean(opts.runTests);
    const forceOverwrite = Boolean(opts.forceOverwrite);
    const allowHighRisk = Boolean(opts.allowHighRisk);
    const state = hud.blockStates.get(block.blockId) || {};

    if (!hud.bridge || !hud.bridgeOnline || typeof hud.bridge.applyQuarantine !== "function") {
      hud.showNotice?.("hodo bridge unavailable — run `hodo -Q` in Emacs subshell.", true);
      return;
    }

    hud.blockStates.set(block.blockId, {
      ...state,
      busy: true,
      badgeText: runTests ? "Validating & promoting quarantine (+ tests)…" : "Validating & promoting quarantine…",
      badgeTone: "info",
    });
    hud._decorateCaptureBlocks?.();

    const nowFn = () => (typeof performance?.now === "function" ? performance.now() : Date.now());
    const rttStart = nowFn();
    const res = await hud.bridge.applyQuarantine({
      sourceLabel: `gemx-quarantine-turn-${block.turnNumber}`,
      baseHashes: hud.ledger?.activeBaseHashes,
      forceOverwrite,
      allowHighRisk,
      authorizedControlPlaneFiles: hud._resolveSprintAuthorizedFiles?.(),
      runTests,
    });
    const clientRttMs = Math.max(0, Math.round(nowFn() - rttStart));

    if (res.status === 409 && res.data?.conflict) {
      hud.blockStates.set(block.blockId, {
        ...state, busy: false, conflict: true, highRiskBlocked: false, quarantined: true,
        pendingSource: "quarantine", badgeText: res.data.error || "Disk conflict while promoting quarantine!", badgeTone: "err",
      });
      hud._decorateCaptureBlocks?.();
      return;
    }

    if (res.status === 422 && res.data?.high_risk_blocked) {
      hud.blockStates.set(block.blockId, {
        ...state, busy: false, conflict: false, highRiskBlocked: true, quarantined: true,
        pendingSource: "quarantine",
        badgeText: res.data.error || "Security gate paused quarantine promotion — click Confirm Privileged Apply.", badgeTone: "err",
      });
      hud._decorateCaptureBlocks?.();
      return;
    }

    if (!res.ok || !res.data || (res.status !== undefined && res.status !== 200)) {
      const qInfo = res.data?.quarantine || state.quarantineInfo || {};
      const qErrors = Array.isArray(res.data?.errors) ? res.data.errors : [];
      const errCnt = qErrors.length || qInfo.error_count || 1;
      const qFilesDir = qInfo.files_dir || "tasks/data/.quarantine/files";
      const fallbackErr = res.error || "Quarantine promotion failed";
      hud.blockStates.set(block.blockId, {
        ...state, busy: false, conflict: false, highRiskBlocked: false,
        quarantined: Boolean(res.data?.quarantined !== false),
        quarantineInfo: qInfo, quarantineErrors: qErrors, pendingSource: "quarantine",
        badgeText: qErrors.length > 0 ? `🛠️ Still ${errCnt} error(s) in ${qFilesDir}` : `Error: ${fallbackErr}`, badgeTone: "err",
      });
      hud._decorateCaptureBlocks?.();
      return;
    }

    StagedDraftRevoker.maybeRevokeOnValidTurnOrApply({ hud, block, trigger: "apply_success" });
    hud._recordIngestedSuccess?.(block, state, res.data, "Promoted Quarantine", clientRttMs);
    hud._decorateCaptureBlocks?.();
    const doneBadge = hud.blockStates.get(block.blockId)?.badgeText || "✅ Promoted Quarantine";
    const rttSuffix = /\brtt\s+\d+/i.test(doneBadge) ? "" : ` · RTT ${clientRttMs}ms`;
    hud.showNotice?.(`${doneBadge}${rttSuffix}`, Boolean(res.data?.test_result?.ran && !res.data.test_result.ok));
    void hud.pollBridgeStatus?.(true)?.catch?.(() => {});
    await hud._notifySprintAfterManualIngest?.(block, res.data);
  }

  static _buildQuarantineHeaderRow(hud, doc, block, st, qInfo, filesDir, errorsPath) {
    const hdrRow = doc.createElement("div");
    hdrRow.style.cssText =
      "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;";
    const hdr = doc.createElement("div");
    hdr.style.cssText = "font-weight:700;color:#fca5a5;";
    hdr.textContent =
      `🛠️ Unpacked ${qInfo.file_count || 0} file(s) to ${filesDir}/ ` +
      `· Jump list: ${errorsPath} · Fix in Emacs & click Promote (or run 'hodo -Q')`;
    hdrRow.appendChild(hdr);

    const openBtn = doc.createElement("button");
    openBtn.type = "button";
    openBtn.setAttribute("data-gemx-open-emacs", block.blockId);
    openBtn.textContent = GemxConfig.UI_LABELS?.BAR_OPEN_IN_EMACS || "📝 Open in Emacs";
    openBtn.title = `Open ${errorsPath} non-blockingly via emacsclient -n`;
    openBtn.disabled = Boolean(st.busy);
    openBtn.style.cssText =
      "border:1px solid #60a5fa;background:#1e3a8a;color:#fff;border-radius:5px;padding:2px 8px;font-size:10.5px;font-weight:700;cursor:pointer;";
    openBtn.addEventListener("click", () => {
      hud._handleOpenInEmacs?.(errorsPath, 1)?.catch?.(() => {});
    });
    hdrRow.appendChild(openBtn);

    const fixBtn = doc.createElement("button");
    fixBtn.type = "button";
    fixBtn.setAttribute("data-gemx-send-fix", block.blockId);
    fixBtn.textContent = QuarantineRepairController.SEND_FIX_BUTTON_LABEL;
    fixBtn.title = "Format 422 quarantine diagnostic + [OO-HEADROOM] contract and dispatch Mode B repair";
    fixBtn.disabled = Boolean(st.busy);
    fixBtn.style.cssText =
      "border:1px solid #34d399;background:#065f46;color:#ecfdf5;border-radius:5px;padding:2px 8px;font-size:10.5px;font-weight:700;cursor:pointer;";
    fixBtn.addEventListener("click", () => {
      const fn =
        typeof hud._handleSendQuarantineToFix === "function"
          ? () => hud._handleSendQuarantineToFix(block)
          : () => QuarantineView.sendErrorToFix(hud, block);
      fn()?.catch?.(() => {});
    });
    hdrRow.appendChild(fixBtn);

    QuarantineView.appendCopyErrorButton(
      doc,
      hdrRow,
      () => QuarantineView.formatErrorCopyText(st, hdr.textContent),
      { win: hud.win }
    );
    return hdrRow;
  }

  /** Renders or updates the red Mode B quarantine jump panel beneath bottomBar. */
  static renderQuarantinePanel(hud, block, bottomBar, barScope) {
    const doc = hud?.doc;
    if (!doc || typeof doc.createElement !== "function" || !barScope) return null;
    const st = hud.blockStates.get(block.blockId) || {};
    let panel =
      typeof barScope.querySelector === "function"
        ? barScope.querySelector(`[data-gemx-quarantine="${block.blockId}"]`)
        : null;
    if (!st.quarantined) {
      if (panel) panel.remove();
      return null;
    }
    if (panel && SelectionGuard.hasSelectionIn([panel, bottomBar], doc, hud.shadow || null, hud.win || null)) {
      hud._selectionFreezePending = true;
      hud._ensureSelectionClearListener?.();
      return panel;
    }

    const qInfo = st.quarantineInfo || {};
    const qErrors = Array.isArray(st.quarantineErrors) ? st.quarantineErrors : [];
    const filesDir = qInfo.files_dir || "tasks/data/.quarantine/files";
    const errorsPath = qInfo.errors_path || "tasks/data/.quarantine/ERRORS.txt";
    const errSigParts = qErrors.map((e) =>
      [e.jump_path || e.rel_path || "?", String(e.line || 1), e.message || ""].join("@")
    );
    const renderSig = [filesDir, errorsPath, st.busy ? "1" : "0", errSigParts.join("##")].join("#");
    if (panel && panel.getAttribute("data-render-sig") === renderSig) return panel;
    if (!panel) {
      panel = doc.createElement("div");
      panel.setAttribute("data-gemx-injected", "1");
      panel.setAttribute("data-gemx-quarantine", block.blockId);
      panel.setAttribute("data-gemx-error-banner", "1");
      panel.style.cssText =
        "display:flex;flex-direction:column;gap:6px;padding:9px 12px;margin:0 0 10px 0;" +
        "border-radius:8px;background:rgba(69,10,10,0.88);border:1px solid rgba(248,113,113,0.55);" +
        "color:#fecaca;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11px;user-select:text;";
      if (typeof hud._insertAfterNode === "function") {
        hud._insertAfterNode(bottomBar?.parentNode || barScope, bottomBar, panel);
      } else {
        (bottomBar?.parentNode || barScope).appendChild?.(panel);
      }
    }

    panel.setAttribute("data-render-sig", renderSig);
    panel.innerHTML = "";
    panel.appendChild(
      QuarantineView._buildQuarantineHeaderRow(hud, doc, block, st, qInfo, filesDir, errorsPath)
    );
    for (const err of qErrors) {
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;color:#fee2e2;";
      const locCode = doc.createElement("code");
      locCode.style.cssText =
        "padding:1px 5px;border-radius:4px;background:rgba(15,23,42,0.75);color:#fcd34d;font-size:10.5px;cursor:pointer;";
      const locTarget = err.jump_path || err.rel_path || "raw_capture.txt";
      const lineNum = Number(err.line) || 1;
      locCode.textContent = `${locTarget} (line ${lineNum})`;
      locCode.title = `Click to jump to ${locTarget}:${lineNum} in Emacs`;
      locCode.addEventListener("click", () => {
        hud._handleOpenInEmacs?.(locTarget, lineNum)?.catch?.(() => {});
      });
      const msgSpan = doc.createElement("span");
      msgSpan.textContent = String(err.message || "Validation error");
      row.appendChild(locCode);
      row.appendChild(msgSpan);
      panel.appendChild(row);
    }
    return panel;
  }

  /** Appends Apply, Emacs, Promote, Force Overwrite, and 422 gate buttons to rightEl. */
  static appendCaptureGateButtons(hud, block, st, rightEl, mkBtn) {
    const autoRunTests = block.shouldRunTests !== undefined ? Boolean(block.shouldRunTests) : GemxConfig.shouldRunTestsForCapture(block);
    const smartLabel = autoRunTests ? "⚡ Apply & Test" : "⬇️ Apply via hodo";
    const smartBg = autoRunTests ? "#0f766e" : "#1e40af";
    const smartTip = autoRunTests
      ? "Apply complete code/manifest files via hodo and run unit tests for touched projects"
      : block.hasIncompletePart
      ? "Stage PART=k/N chunk via hodo without running tests until final part arrives"
      : "Apply non-code specs or ledger channels via hodo";

    rightEl.appendChild(mkBtn(smartLabel, smartBg, smartTip, () => hud._handleCaptureApply(block, { runTests: autoRunTests })));

    if (st.quarantined) {
      const qErrPath = st.quarantineInfo?.errors_path || "tasks/data/.quarantine/ERRORS.txt";
      const openLbl = GemxConfig.UI_LABELS?.BAR_OPEN_IN_EMACS || "📝 Open in Emacs";
      rightEl.appendChild(mkBtn(openLbl, "#1e3a8a", `Open ${qErrPath} non-blockingly via emacsclient -n`, () => hud._handleOpenInEmacs(qErrPath, 1)));
      const promLbl = autoRunTests ? "🔧 Promote & Test" : "🔧 Promote Quarantine";
      rightEl.appendChild(mkBtn(promLbl, "#b45309", "Validate and promote your Emacs-repaired files in tasks/data/.quarantine/ via hodo", () => hud._handleQuarantinePromote(block, { runTests: autoRunTests })));
    }

    const dispatchGateOverride = (overrideOpts) =>
      st.pendingSource === "quarantine"
        ? hud._handleQuarantinePromote(block, { runTests: autoRunTests, ...overrideOpts })
        : hud._handleCaptureApply(block, { runTests: autoRunTests, ...overrideOpts });

    if (st.conflict) {
      rightEl.appendChild(mkBtn("⚠️ Force Overwrite", "#991b1b", "Overwrite external disk edits", () => dispatchGateOverride({ forceOverwrite: true, allowHighRisk: Boolean(st.highRiskBlocked) })));
    }
    if (st.highRiskBlocked) {
      rightEl.appendChild(mkBtn("🛡️ Confirm Privileged Apply", "#7c2d12", "Explicitly authorize control-plane or high-risk file write after reviewing code", () => dispatchGateOverride({ forceOverwrite: Boolean(st.conflict), allowHighRisk: true })));
    }
  }

  /** Renders or removes the top jump/fold strip on tall Mode B capture blocks. */
  static syncTallBlockTopStrip(hud, block, host, barScope, bottomBar, chanSummary, folded, minLines, mkBtn, onToggleFold) {
    let topStrip = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-top="${block.blockId}"]`) : null;
    if (block.lineCount < minLines) {
      if (topStrip) topStrip.remove();
      return null;
    }
    if (topStrip && SelectionGuard.hasSelectionIn(topStrip, hud.doc, hud.shadow || null, hud.win || null)) {
      return topStrip;
    }
    if (!topStrip) {
      topStrip = hud.doc.createElement("div");
      topStrip.setAttribute("data-gemx-injected", "1");
      topStrip.setAttribute("data-gemx-top", block.blockId);
      topStrip.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 9px;margin:4px 0 2px 0;" +
        "border-radius:6px;background:rgba(15,23,42,0.72);border:1px dashed rgba(100,116,139,0.45);color:#94a3b8;" +
        "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:10.5px;";
      if (host === block.preEl && host.parentNode) host.parentNode.insertBefore(topStrip, host);
      else host.insertBefore(topStrip, host.firstChild);
    }
    topStrip.innerHTML = "";
    const topHint = hud.doc.createElement("span");
    topHint.textContent = `${chanSummary} · ${block.lineCount} lines`;
    const topBtns = hud.doc.createElement("div");
    topBtns.style.cssText = "display:flex;gap:5px;";
    topBtns.appendChild(mkBtn("⤵ Jump to Controls", "#1e293b", "Scroll to bottom Mode B bar", () => bottomBar.scrollIntoView?.({ behavior: "smooth", block: "center" })));
    topBtns.appendChild(mkBtn(folded ? "↕ Expand" : "↕ Fold", "#1e293b", "Toggle block height", () => onToggleFold(topStrip)));
    topStrip.appendChild(topHint);
    topStrip.appendChild(topBtns);
    return topStrip;
  }
}
