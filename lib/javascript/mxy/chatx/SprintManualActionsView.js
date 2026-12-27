/**
 * Renders Sprint Drawer active-plan controls, Stage-4 / post-sprint manual
 * actions, compacted rescue banners, Turn-0 planner UI, and 409 force-overwrite.
 */

import { ExtensionReloader } from "./ExtensionReloader.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";
import { SprintBatchTableView } from "./SprintBatchTableView.js";
import { SprintController } from "./SprintController.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";

const DRAWER_STYLES = Object.freeze({
  TOP_CTRLS: "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;",
  INLINE_WRAP: "display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;",
  CTRL_ROW: "display:flex;gap:5px;align-items:center;flex-wrap:wrap;",
  STATUS_SPAN: "font-weight:700;color:#e2e8f0;",
  DETAIL_TEXT: "color:#cbd5e1;font-size:11px;",
  MUTED_HINT: "color:#94a3b8;font-size:10.5px;",
  HISTORY_TEXT: "color:#93c5fd;font-size:10.5px;",
  STAGE4_BOX:
    "border:1px solid #f59e0b;background:rgba(245,158,11,0.12);padding:8px;" +
    "border-radius:6px;display:flex;flex-direction:column;gap:6px;",
  ACTION_ROW:
    "display:flex;justify-content:space-between;align-items:flex-start;gap:8px;" +
    "padding:5px 7px;border-radius:5px;background:rgba(15,23,42,0.65);",
  ACTION_LEFT: "display:flex;flex-direction:column;gap:3px;flex:1;min-width:0;",
  ACTION_TITLE: "font-weight:600;color:#e2e8f0;",
  CMD_PRE: "margin:0;padding:4px 6px;border-radius:4px;background:rgba(2,6,23,0.75);overflow-x:auto;",
  CMD_CODE: "color:#93c5fd;font-size:10.5px;white-space:pre;",
  VERIFY_BTN: "width:100%;padding:6px 10px;font-weight:700;",
  COMPACTED_BOX:
    "background:rgba(127,29,29,0.92);border:1px solid #f87171;color:#fee2e2;" +
    "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;",
  COMPACTED_MSG: "font-size:11px;font-weight:600;flex:1 1 240px;",
});

/** Renders Sprint Drawer manual actions, rescue banners, planner box, and active plan controls. */
export class SprintManualActionsView {
  static _isHandedOffParentState(renderer, st) {
    if (typeof renderer?._isHandedOffParentState === "function") return renderer._isHandedOffParentState(st);
    if (!st || (!st.plan && !st.seedManifest) || st.status === SprintController.STATUS.HANDOFF_PACKING) return false;
    if (SprintHandoffRecoveryHelper.isHandedOffParentState(st)) {
      st.isHandedOffParent = true;
      return true;
    }
    return Boolean(
      st.isHandedOffParent &&
        !SprintController.isBusyStatus(st.status) &&
        st.status !== SprintController.STATUS.COMPLETED &&
        st.status !== SprintController.STATUS.STOPPED
    );
  }

  static _createReloadChelaxButton(renderer, id = "gxDrawerReloadChelax") {
    const btn = ExtensionReloader.createReloadButton(renderer.doc, {
      id,
      className: "gx-btn",
      getContext: () => ({
        runtimeMessenger:
          renderer.runtimeMessenger || renderer.sprintController?.runtimeMessenger || renderer.injector?.runtimeMessenger || null,
        onNotify: renderer.onNotify,
      }),
    });
    if (btn && renderer.els) renderer.els.btnReloadChelax = btn;
    return btn;
  }

  static _buildDesignDrawerSection(renderer, ctrl, st) {
    const turns = ctrl && typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    return SprintArchetypeHelper.renderDesignDecisionsSection(renderer.doc, st, turns, (implSeed) =>
      SprintManualActionsView.spawnImplSprintFromDesign(renderer, implSeed)
    );
  }

  /** Spawns an implementation sprint in a new tab or in-tab from a locked design sprint seed. */
  static async spawnImplSprintFromDesign(renderer, implSeed) {
    try {
      const rawJson = JSON.stringify(implSeed);
      const seedBlock = {
        blockId: `design-handoff-${implSeed.sprint_id}`,
        hasSprintBlock: true,
        isSprintOnlyBlock: true,
        channels: ["SPRINT"],
        sprintPayloads: [rawJson],
        rawText: `[SPRINT]\n${rawJson}\n[/SPRINT]`,
      };
      const messenger = renderer._resolveRuntimeMessenger?.() || renderer.runtimeMessenger || renderer.sprintController?.runtimeMessenger || null;
      if (typeof messenger === "function") {
        await renderer.launchSprintCardInNewTab(seedBlock);
      } else if (renderer.sprintController && typeof renderer.sprintController.startSeedDiscovery === "function") {
        await renderer.sprintController.startSeedDiscovery(implSeed);
      }
    } catch (err) {
      renderer.onNotify?.(`Spawn Implementation Sprint error: ${err?.message || String(err)}`, true);
    }
  }

  /** Resolves a PAUSED_CONFLICT 409 base-hash conflict via forceOverwrite and refreshes drawer UI. */
  static async triggerForceOverwriteConflict(renderer, btnEl, drawerTitleEl, drawerBodyEl, ledger = null) {
    const ctrl = renderer?.sprintController;
    if (!ctrl) return;
    if (btnEl) btnEl.disabled = true;
    try {
      const pendingId = ctrl.state?.pendingBlockId || null;
      if (typeof renderer.onForceOverwriteConflict === "function") {
        await renderer.onForceOverwriteConflict(pendingId);
      } else if (renderer.bridge) {
        const turns = ctrl.getTurns?.() || [];
        const allBlocks = turns.flatMap((t) =>
          (t?.captureBlocks || []).map((b) => ({ ...b, turnNumber: b.turnNumber || t.turnNumber || 1 }))
        );
        const targetBlk =
          (pendingId && allBlocks.find((b) => b.blockId === pendingId)) ||
          allBlocks.filter((b) => b?.isCaptureBlock && !b.isSprintOnlyBlock && !b.isReadOnlyDiscoveryBlock).at(-1) ||
          null;
        if (!targetBlk) throw new Error("No pending conflict capture block found to overwrite.");
        const authFiles = ctrl.state?.plan?.authorizedControlPlaneFiles || null;
        const sprintId = ctrl.state?.plan?.sprint_id || null;
        let res = null;
        if (ctrl.state?.inQuarantineRepair && typeof renderer.bridge.applyQuarantine === "function") {
          res = await renderer.bridge.applyQuarantine({
            sourceLabel: `gemx-force-quarantine-t${targetBlk.turnNumber}`,
            forceOverwrite: true, allowHighRisk: false, authorizedControlPlaneFiles: authFiles, runTests: false, sprintId,
          });
        } else if (typeof renderer.bridge.ingestCapture === "function") {
          const cleanBody = SprintController._stripOuterCaptureFence(targetBlk.rawText || "");
          const f5 = "\x60".repeat(5);
          res = await renderer.bridge.ingestCapture(`${f5}text\n${cleanBody}\n${f5}\n`, {
            sourceLabel: `gemx-force-sprint-t${targetBlk.turnNumber}`,
            forceOverwrite: true, allowHighRisk: false, authorizedControlPlaneFiles: authFiles, runTests: false, sprintId,
          });
        }
        if (!res || !res.ok || !res.data) {
          throw new Error(res?.data?.error || res?.error || "Force Overwrite failed.");
        }
        if (res.data.updated_sha12) renderer.injector?.recordAppliedHashes?.(res.data.updated_sha12);
        ctrl._recordAppliedBlockIds?.([targetBlk], targetBlk.turnNumber);
        ctrl.onBlockStateUpdate?.(targetBlk.blockId, {
          busy: false, conflict: false, quarantined: false, badgeText: "✅ Force Overwrite applied", badgeTone: "ok",
        });
        await ctrl.notifyManualBlockResolved?.(targetBlk, res.data);
      }
    } catch (err) {
      renderer.onNotify?.(`Force Overwrite error: ${err?.message || String(err)}`, true);
    } finally {
      if (btnEl) btnEl.disabled = false;
      renderer.syncHudState?.(ledger, false, true);
      if (drawerTitleEl && drawerBodyEl) {
        renderer.renderSprintDrawer?.(drawerTitleEl, drawerBodyEl, ledger, { forceRebuild: true });
      }
      renderer.onDecorateBlocks?.();
    }
  }

  /** Builds the Stage-4 host-action verification card or post-sprint manual actions list. */
  static buildManualActionsBox(renderer, ctrl, st, manualActions, drawerTitleEl, drawerBodyEl, ledger, isStage4Gate) {
    const doc = renderer.doc;
    const actionsBox = Object.assign(doc.createElement("div"), { className: "gx-sprint-box" });
    if (isStage4Gate) actionsBox.style.cssText = DRAWER_STYLES.STAGE4_BOX;
    const actHdr = Object.assign(doc.createElement("div"), {
      className: "gx-sec-title",
      title: st.completedActionsRelPath || "Persisted to tasks/data/LAST_SPRINT_ACTIONS.md on sprint completion",
      textContent: isStage4Gate
        ? `🛠️ Stage-4 Host Action Verification Required · ${manualActions.length}`
        : `Post-Sprint Manual Actions · ${manualActions.length}`,
    });
    actionsBox.appendChild(actHdr);

    for (const act of manualActions) {
      const row = doc.createElement("div");
      row.style.cssText = DRAWER_STYLES.ACTION_ROW;
      const left = doc.createElement("div");
      left.style.cssText = DRAWER_STYLES.ACTION_LEFT;
      const titleSpan = Object.assign(doc.createElement("span"), { textContent: act.title });
      titleSpan.style.cssText = DRAWER_STYLES.ACTION_TITLE;
      if (act.note) titleSpan.title = act.note;
      left.appendChild(titleSpan);
      if (act.command) {
        const preEl = doc.createElement("pre");
        preEl.style.cssText = DRAWER_STYLES.CMD_PRE;
        const cmdCode = Object.assign(doc.createElement("code"), { textContent: act.command });
        cmdCode.style.cssText = DRAWER_STYLES.CMD_CODE;
        preEl.appendChild(cmdCode);
        left.appendChild(preEl);
      }
      row.appendChild(left);
      if (act.command) {
        const copyBtn = Object.assign(doc.createElement("button"), {
          type: "button", className: "gx-btn", textContent: "📋 Copy", title: "Copy manual action command to clipboard",
        });
        copyBtn.addEventListener("click", () => {
          const clip = globalThis.navigator?.clipboard;
          if (typeof clip?.writeText === "function") {
            clip.writeText(act.command).then(
              () => renderer.onNotify?.(`Copied: ${act.command}`, false),
              () => renderer.onNotify?.("Clipboard copy failed.", true)
            );
          }
        });
        row.appendChild(copyBtn);
      }
      actionsBox.appendChild(row);
    }

    if (isStage4Gate && ctrl && typeof ctrl.completeManualActionsGate === "function") {
      const verifyBtn = Object.assign(doc.createElement("button"), {
        type: "button", id: "gxBtnVerifyCompleteSprint", className: "gx-btn ok",
        textContent: "✅ Mark Host Actions Verified & Complete Sprint",
        title: "Confirm host terminal commands ran cleanly and mark sprint COMPLETED",
      });
      verifyBtn.style.cssText = DRAWER_STYLES.VERIFY_BTN;
      verifyBtn.addEventListener("click", async () => {
        try {
          verifyBtn.disabled = true;
          await ctrl.completeManualActionsGate("Verified via Sprint Drawer.");
          renderer.syncHudState?.(ledger, false, true);
          renderer.renderSprintDrawer?.(drawerTitleEl, drawerBodyEl, ledger);
          renderer.onDecorateBlocks?.();
        } catch (err) {
          verifyBtn.disabled = false;
          renderer.onNotify?.(`Complete sprint error: ${err.message}`, true);
        }
      });
      actionsBox.appendChild(verifyBtn);
    }
    return actionsBox;
  }

  /** Builds the PAUSED_COMPACTED DOM Rescue & Handoff banner box for Sprint Drawer. */
  static buildCompactedRescueBox(renderer, ctrl, st) {
    const doc = renderer.doc;
    const box = Object.assign(doc.createElement("div"), { id: "gxDrawerCompactedBanner", className: "gx-sprint-box" });
    box.style.cssText = DRAWER_STYLES.COMPACTED_BOX;
    const msg = Object.assign(doc.createElement("span"), {
      id: "gxDrawerCompactedMsg",
      textContent: st.statusDetail || "🚨 Server KV compaction detected — rescue intact DOM turns into a fresh tab.",
    });
    msg.style.cssText = DRAWER_STYLES.COMPACTED_MSG;
    const btn = Object.assign(doc.createElement("button"), {
      type: "button", id: "gxDrawerCompactedRescue", className: "gx-btn danger", textContent: "🛟 Rescue & Handoff",
      title: "Harvest intact browser DOM Turns 1..t-1 (quarantining Turn t) and stage a fresh chat",
    });
    btn.addEventListener("click", async () => {
      const guard = renderer.compactionGuard || ctrl?.compactionGuard || null;
      try {
        btn.disabled = true;
        if (guard && typeof guard.rescueUncompactedDomAndHandoff === "function") await guard.rescueUncompactedDomAndHandoff();
        else if (ctrl && typeof ctrl.spawnFreshChatAndContinue === "function") await ctrl.spawnFreshChatAndContinue();
      } catch (err) {
        renderer.onNotify?.(`DOM Rescue failed: ${err?.message || String(err)}`, true);
      } finally {
        btn.disabled = false;
      }
    });
    box.appendChild(msg);
    box.appendChild(btn);
    return box;
  }

  /** Mounts idle/seed header controls, drift badge, reclaim, reload, and Turn-0 planner box. */
  static mountDrawerPlannerAndIdleCtrls(renderer, drawerBodyEl, { hasPlan, hasSeed, st, yoloLbl, drawerTitleEl = null, ledger = null } = {}) {
    const doc = renderer.doc;
    if (!hasPlan) {
      const ctrl = renderer.sprintController;
      const topCtrls = Object.assign(doc.createElement("div"), { id: "gxSprintDrawerCtrls" });
      topCtrls.style.cssText = DRAWER_STYLES.TOP_CTRLS;
      if (hasSeed && st?.seedManifest) {
        const seedHead = doc.createElement("span");
        seedHead.style.cssText = DRAWER_STYLES.INLINE_WRAP;
        seedHead.appendChild(Object.assign(doc.createElement("span"), { textContent: `🔎 ${st.seedManifest.sprint_id} · ${st.status}` }));
        const badge = SprintArchetypeHelper.createKindBadgeEl(doc, st.seedManifest);
        if (badge) seedHead.appendChild(badge);
        topCtrls.appendChild(seedHead);
      }
      const drift = renderer._resolveCatalogDriftInfo?.() || { visible: false };
      if (drift.visible) {
        const dBadge = Object.assign(doc.createElement("span"), { id: "gxDrawerCatalogDriftBadge", className: "gx-drift-badge visible" });
        dBadge.setAttribute?.("data-gemx-catalog-drift", "1");
        renderer._syncDriftBadgeEl?.(dBadge, drift);
        topCtrls.appendChild(dBadge);
      }
      if (hasSeed && ctrl && SprintManualActionsView._isHandedOffParentState(renderer, st)) {
        const reclaimBtn = Object.assign(doc.createElement("button"), {
          type: "button", id: "gxDrawerReclaimHere", className: "gx-btn ok",
          textContent: SprintHandoffRecoveryHelper.LABEL_RECLAIM_AND_RESUME,
          title: "Clear parent handoff lock and resume sprint execution in this chat",
        });
        reclaimBtn.addEventListener("click", async () => {
          reclaimBtn.disabled = true;
          try {
            const r = await SprintHandoffRecoveryHelper.reclaimAndResumeHere(ctrl);
            if (r?.ok === false && r.error) renderer.onNotify?.(r.error, true);
            else st.isHandedOffParent = false;
          } catch (e) { renderer.onNotify?.(`Reclaim error: ${e.message}`, true); }
          finally {
            reclaimBtn.disabled = false;
            renderer.syncHudState?.(ledger, false, true);
            if (drawerTitleEl) renderer.renderSprintDrawer?.(drawerTitleEl, drawerBodyEl, ledger, { forceRebuild: true });
          }
        });
        topCtrls.appendChild(reclaimBtn);
      }
      if (yoloLbl) topCtrls.appendChild(yoloLbl);
      const reloadBtn = SprintManualActionsView._createReloadChelaxButton(renderer);
      if (reloadBtn) topCtrls.appendChild(reloadBtn);
      drawerBodyEl.appendChild(topCtrls);
      const designSec = hasSeed && st?.seedManifest ? SprintManualActionsView._buildDesignDrawerSection(renderer, ctrl, st) : null;
      if (designSec) drawerBodyEl.appendChild(designSec);
    }
    const hidePlanner = Boolean(hasPlan || hasSeed);
    const plannerBox = Object.assign(doc.createElement("div"), { id: "gxSprintPlannerBox", className: "gx-sprint-box", hidden: hidePlanner });
    plannerBox.style.display = hidePlanner ? "none" : "";
    const secLabel = Object.assign(doc.createElement("la" + "bel"), {
      className: "gx-sec-title", textContent: "Turn-0 Sprint Objective",
      title: "Describe the multi-batch engineering objective to hydrate into config/prompts/sprint_plan.md",
    });
    secLabel.setAttribute("for", "gxSprintTaskInput");
    plannerBox.appendChild(secLabel);
    const ta = Object.assign(doc.createElement("textarea"), {
      id: "gxSprintTaskInput", className: "gx-sprint-ta", rows: 4, value: renderer.draftTaskObjective || "",
      placeholder: "Describe target projects, classes, edge cases, and architectural scope for Turn-0 SPRINT planning…",
    });
    ta.addEventListener("input", () => { renderer.draftTaskObjective = ta.value; });
    plannerBox.appendChild(ta);
    const actionRow = doc.createElement("div");
    actionRow.style.cssText = DRAWER_STYLES.TOP_CTRLS;
    const hintSpan = Object.assign(doc.createElement("span"), { textContent: "Stages canonical config/prompts/sprint_plan.md in [HIGH] without auto-sending." });
    hintSpan.style.cssText = DRAWER_STYLES.MUTED_HINT;
    actionRow.appendChild(hintSpan);
    const stageBtn = Object.assign(doc.createElement("button"), {
      type: "button", id: "gxBtnStageSprintPlan", className: "gx-btn sprint",
      textContent: "📋 Stage Turn-0 [SPRINT] Planner",
      title: "Load config/prompts/sprint_plan.md from hodo:8766 and pre-fill Gemini's composer",
    });
    stageBtn.addEventListener("click", async () => {
      try { stageBtn.disabled = true; await renderer.stageTurnZeroPlannerPrompt(ta.value); }
      catch (err) { renderer.onNotify?.(`Stage planner error: ${err.message}`, true); }
      finally { stageBtn.disabled = false; }
    });
    actionRow.appendChild(stageBtn);
    plannerBox.appendChild(actionRow);
    drawerBodyEl.appendChild(plannerBox);
  }

  static _buildActivePlanControlRow(renderer, ctrl, st, ctx, refreshDrawer) {
    const doc = renderer.doc;
    const ctrlRow = Object.assign(doc.createElement("div"), { id: "gxSprintDrawerCtrls" });
    ctrlRow.style.cssText = DRAWER_STYLES.CTRL_ROW;
    if (ctx.yoloLbl) ctrlRow.appendChild(ctx.yoloLbl);
    const reloadBtn = SprintManualActionsView._createReloadChelaxButton(renderer);
    if (reloadBtn) ctrlRow.appendChild(reloadBtn);

    const addBtn = (id, cls, txt, tip, onClick, disabled = false) => {
      const b = Object.assign(doc.createElement("button"), {
        type: "button", id, className: `gx-btn ${cls}`.trim(), textContent: txt, title: tip, disabled: Boolean(disabled),
      });
      b.addEventListener("click", () => onClick(b));
      if (typeof b.dispatchEvent !== "function") {
        b.dispatchEvent = (ev) => (ev?.type === "click" && typeof b.clickAsync === "function" ? b.clickAsync() : b.dispatch?.(ev?.type || "click", ev));
      }
      ctrlRow.appendChild(b);
    };
    const runParentAct = async (btn, fn, errPrefix, onOk = null) => {
      const prevTabId = st.handoffTabId;
      try {
        btn.disabled = true;
        const r = await fn();
        if (r && r.ok === false) {
          if (!st.handoffTabId && prevTabId) st.handoffTabId = prevTabId;
          st.isHandedOffParent = true;
          if (r.error) renderer.onNotify?.(r.error, true);
        } else if (typeof onOk === "function") onOk(r);
      } catch (e) {
        if (!st.handoffTabId && prevTabId) st.handoffTabId = prevTabId;
        st.isHandedOffParent = true;
        renderer.onNotify?.(`${errPrefix}: ${e.message}`, true);
      } finally { btn.disabled = false; refreshDrawer(); }
    };

    const isParentHandoff = SprintManualActionsView._isHandedOffParentState(renderer, st);
    if (st.handoffTabId !== null && st.handoffTabId !== undefined && st.handoffTabId !== "") {
      addBtn("gxDrawerFocusContinuationTab", "sprint", "↗ Focus Continuation Tab", `Switch Chrome focus to continuation Tab #${st.handoffTabId}`, () =>
        ctrl.focusContinuationTab?.().catch((e) => renderer.onNotify?.(`Focus tab error: ${e.message}`, true))
      );
    }
    if (isParentHandoff) {
      addBtn("gxDrawerRespawnContinuation", "sprint", SprintHandoffRecoveryHelper.LABEL_RESPAWN_CONTINUATION, "Pack latest verified files and spawn a fresh continuation chat tab", (b) =>
        runParentAct(b, () => SprintHandoffRecoveryHelper.respawnContinuationChat(ctrl), "Respawn error")
      );
      addBtn("gxDrawerReclaimHere", "ok", SprintHandoffRecoveryHelper.LABEL_RECLAIM_AND_RESUME, "Clear parent handoff lock and resume sprint execution in this chat", (b) =>
        runParentAct(b, () => SprintHandoffRecoveryHelper.reclaimAndResumeHere(ctrl), "Reclaim error", () => { st.isHandedOffParent = false; })
      );
    }
    if (ctrl.isRunning()) {
      addBtn("gxDrawerSprintPause", "", "⏸ Pause", "Pause Auto-Sprint", () => { ctrl.pauseSprint("Paused from Sprint drawer."); refreshDrawer(); }, st.status === SprintController.STATUS.HANDOFF_PACKING);
    } else if ((ctrl.isPaused() || SprintController.isHaltedStatus(st.status) || ctx.turnStreaming) && st.status !== SprintController.STATUS.PAUSED_CONTEXT_GATE) {
      addBtn("gxDrawerSprintResume", "ok", "▶ Resume", "Resume Auto-Sprint", (btn) => renderer._triggerResumeAction?.(btn, "Resume error"), Boolean(ctrl._resumePending));
    }
    if (ctx.isConflictPaused) {
      addBtn("gxDrawerForceOverwrite", "danger", GemxConfig.UI_LABELS?.BTN_FORCE_OVERWRITE || "⚠️ Force Overwrite", "Overwrite 409 base-hash conflict via hodo and resume sprint", (btn) =>
        SprintManualActionsView.triggerForceOverwriteConflict(renderer, btn, ctx.drawerTitleEl, ctx.drawerBodyEl, ctx.ledger)
      );
    }
    if (st.status === SprintController.STATUS.PAUSED_CONTEXT_GATE && !isParentHandoff) {
      addBtn("gxDrawerSprintLease", "ok", "▶ Proceed 1 More Turn Here", "Grant strict 1-turn context lease in current chat", () => ctrl.proceedOneMoreTurnHere().catch((e) => renderer.onNotify?.(`Lease error: ${e.message}`, true)));
      addBtn("gxDrawerSprintHandoff", "sprint", "🔀 Spawn Fresh Chat", "Pack bundles and continue remaining sprint batches in a fresh Gemini tab", () => ctrl.spawnFreshChatAndContinue().catch((e) => renderer.onNotify?.(`Handoff error: ${e.message}`, true)));
    }
    addBtn("gxDrawerSprintStop", "danger", "⏹ Stop", "Stop and clear active sprint state", () => {
      st.isHandedOffParent = false;
      ctrl.stopSprint("Stopped from Sprint drawer.");
      refreshDrawer();
      renderer.onDecorateBlocks?.();
    });
    return ctrlRow;
  }

  /** Renders the active sprint plan drawer box including controls, gates, and Model batch table. */
  static renderActivePlanDrawerBox(renderer, ctrl, st, ctx = {}) {
    const doc = renderer.doc;
    const activeBox = Object.assign(doc.createElement("div"), { className: "gx-sprint-box" });
    const hdr = doc.createElement("div");
    hdr.style.cssText = DRAWER_STYLES.TOP_CTRLS;
    const describeFn = typeof ctx.describeStatus === "function" ? ctx.describeStatus : renderer.constructor?.describeStatus;
    const statusInfo = ctx.isCompactedPaused
      ? { label: "COMPACTED", icon: "🚨", tone: "err" }
      : (typeof describeFn === "function" ? describeFn(st.status) : { label: st.status || "IDLE", icon: "🏁", tone: "ok" });

    const leftStatus = doc.createElement("span");
    leftStatus.style.cssText = DRAWER_STYLES.INLINE_WRAP;
    const statusSpan = Object.assign(doc.createElement("span"), { textContent: `${statusInfo.icon} ${st.plan.sprint_id} · ${st.status}` });
    statusSpan.style.cssText = DRAWER_STYLES.STATUS_SPAN;
    leftStatus.appendChild(statusSpan);
    const kindBadge = SprintArchetypeHelper.createKindBadgeEl(doc, st.plan);
    if (kindBadge) leftStatus.appendChild(kindBadge);
    const drift = renderer._resolveCatalogDriftInfo?.() || { visible: false };
    if (drift.visible) {
      const dBadge = Object.assign(doc.createElement("span"), { id: "gxDrawerCatalogDriftBadge", className: "gx-drift-badge visible" });
      dBadge.setAttribute?.("data-gemx-catalog-drift", "1");
      renderer._syncDriftBadgeEl?.(dBadge, drift);
      leftStatus.appendChild(dBadge);
    }
    hdr.appendChild(leftStatus);

    const refreshDrawer = () => {
      renderer.syncHudState?.(ctx.ledger, false, true);
      renderer.renderSprintDrawer?.(ctx.drawerTitleEl, ctx.drawerBodyEl, ctx.ledger, { forceRebuild: true });
    };
    hdr.appendChild(SprintManualActionsView._buildActivePlanControlRow(renderer, ctrl, st, ctx, refreshDrawer));
    activeBox.appendChild(hdr);

    if (st.statusDetail) {
      const detailDiv = Object.assign(doc.createElement("div"), { textContent: st.statusDetail });
      detailDiv.style.cssText = DRAWER_STYLES.DETAIL_TEXT;
      activeBox.appendChild(detailDiv);
    }
    if (ctx.isCompactedPaused) activeBox.appendChild(SprintManualActionsView.buildCompactedRescueBox(renderer, ctrl, st));
    if (ctx.isStage4Gate) {
      activeBox.appendChild(SprintManualActionsView.buildManualActionsBox(renderer, ctrl, st, ctx.manualActions, ctx.drawerTitleEl, ctx.drawerBodyEl, ctx.ledger, true));
    }
    const designSec = SprintManualActionsView._buildDesignDrawerSection(renderer, ctrl, st);
    if (designSec) activeBox.appendChild(designSec);

    activeBox.appendChild(SprintBatchTableView.buildPlanBatchesTable({
      doc, ctrl, st,
      onMutateDone: () => { refreshDrawer(); renderer.onDecorateBlocks?.(); },
      onNotify: renderer.onNotify,
    }));

    if (Array.isArray(st.plan.updateHistory) && st.plan.updateHistory.length > 0) {
      const histDiv = Object.assign(doc.createElement("div"), {
        textContent: "Queue Updates: " + st.plan.updateHistory.map((u) => (u.reason ? `${u.op} (${u.reason})` : u.op)).join(" -> "),
      });
      histDiv.style.cssText = DRAWER_STYLES.HISTORY_TEXT;
      activeBox.appendChild(histDiv);
    }
    return activeBox;
  }
}
