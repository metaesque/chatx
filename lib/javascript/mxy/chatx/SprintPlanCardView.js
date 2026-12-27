/**
 * Renders in-page Mode B [SPRINT] Plan/Seed Cards, [SPRINT_UPDATE] badges,
 * and coordinates new-tab card launch packing and handoffs for GemX.
 */

import { GemxConfig } from "./GemxConfig.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { SprintArchetypeHelper } from "./SprintArchetypeHelper.js";
import { SprintBatchTableView } from "./SprintBatchTableView.js";
import { SprintContextGate } from "./SprintContextGate.js";
import { SprintController } from "./SprintController.js";
import { SprintDuplicateLaunchGuard } from "./SprintDuplicateLaunchGuard.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const NON_INTERFACE_PROJECTS = new Set(["config"]);
const FENCE_UNWRAP_RE = /^`{3,}[a-z0-9_-]*\r?\n([\s\S]*?)\r?\n`{3,}$/i;

const CARD_STYLES = Object.freeze({
  PANEL:
    "display:flex;flex-direction:column;gap:8px;padding:11px 13px;margin:0 0 12px 0;" +
    "border-radius:8px;background:#0b1324;border:1px solid #10b981;color:#e2e8f0;" +
    "font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11.5px;",
  HDR_ROW: "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;",
  LEFT_TITLE: "display:flex;flex-direction:column;gap:2px;",
  TITLE_LINE: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;",
  SUB_META: "color:#94a3b8;font-size:10.5px;",
  BTN_ROW: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;",
  ERR_TEXT: "font-weight:700;color:#fca5a5;",
  OBJ_BOX:
    "padding:5px 8px;border-radius:5px;background:rgba(30,41,59,0.6);" +
    "border:1px solid rgba(148,163,184,0.18);color:#cbd5e1;font-size:11px;",
  BATCH_LIST: "display:flex;flex-direction:column;gap:4px;",
  BATCH_ROW_BASE:
    "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;" +
    "padding:4px 8px;border-radius:5px;border:1px solid rgba(148,163,184,0.18);",
  BATCH_LEFT: "font-weight:600;color:#f1f5f9;",
  BATCH_RIGHT: "color:#93c5fd;font-size:10.5px;",
  PILL_SUPERSEDED:
    "padding:2px 7px;border-radius:5px;font-size:10px;font-weight:800;" +
    "background:rgba(100,116,139,0.35);border:1px solid #94a3b8;color:#cbd5e1;",
  BTN_RESUME:
    "border:1px solid #4ade80;background:#166534;color:#fff;border-radius:6px;" +
    "padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer;",
  BTN_LAUNCH_BASE:
    "border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;border-radius:6px;" +
    "padding:4px 10px;font-size:11px;font-weight:700;",
  BTN_START_BASE:
    "border:1px solid #34d399;background:#065f46;color:#ecfdf5;border-radius:6px;" +
    "padding:4px 11px;font-size:11px;font-weight:700;",
  UPDATE_BADGE_BASE:
    "display:flex;flex-direction:column;gap:4px;padding:6px 10px;margin:0 0 8px 0;" +
    "border-radius:6px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11px;",
});

const UPDATE_PALETTES = Object.freeze({
  applied: Object.freeze({
    bg: "rgba(20,83,45,0.34)", border: "rgba(74,222,128,0.55)",
    fg: "#dcfce7", lineFg: "#86efac", tag: "✅ Applied",
  }),
  rejected: Object.freeze({
    bg: "rgba(127,29,29,0.36)", border: "rgba(248,113,113,0.65)",
    fg: "#fecaca", lineFg: "#fca5a5", tag: "❌ Rejected",
  }),
  pending: Object.freeze({
    bg: "rgba(30,58,138,0.34)", border: "rgba(96,165,250,0.5)",
    fg: "#dbeafe", lineFg: "#bfdbfe", tag: "⏳ Pending",
  }),
});

/** Renders Mode B SPRINT Plan/Seed cards, SPRINT_UPDATE badges, and card launch handoffs. */
export class SprintPlanCardView {
  /** Parses a Mode B [SPRINT] block as either a Turn-0 manifest or a Stage-0 batchless seed. */
  static parseBlockSprintSpec(block) {
    const cleanRaw = SprintController._stripOuterCaptureFence((block && block.rawText) || "");
    const inspected = GemxConfig.inspectCapturePayload(cleanRaw);
    const rawPayloads =
      block && Array.isArray(block.sprintPayloads) && block.sprintPayloads.length > 0
        ? block.sprintPayloads
        : inspected.sprintPayloads;
    if (!rawPayloads || rawPayloads.length === 0) {
      return { ok: false, kind: "manifest", manifest: null, seed: null, error: "No [SPRINT] JSON payload found in block." };
    }
    const channels =
      block && Array.isArray(block.channels) && block.channels.length > 0 ? block.channels : inspected.channels;
    if (channels.some((ch) => ch !== "SPRINT")) {
      return { ok: false, kind: "manifest", manifest: null, seed: null, error: "Turn-0 [SPRINT] block cannot be mixed with [FILE] or other channels." };
    }

    let rawJson = String(rawPayloads[rawPayloads.length - 1] || "").trim();
    const fenceMatch = rawJson.match(FENCE_UNWRAP_RE);
    if (fenceMatch) rawJson = fenceMatch[1].trim();
    let rawObj = null;
    try {
      rawObj = JSON.parse(rawJson);
    } catch (err) {
      return { ok: false, kind: "manifest", manifest: null, seed: null, error: `Invalid JSON in [SPRINT]: ${err?.message || String(err)}` };
    }
    if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
      return { ok: false, kind: "manifest", manifest: null, seed: null, error: "[SPRINT] payload must be a JSON object." };
    }

    const hasBatchEntries = rawObj.batches !== undefined && rawObj.batches !== null && (!Array.isArray(rawObj.batches) || rawObj.batches.length > 0);
    const hasSeedObjective = Boolean(rawObj.prompt || rawObj.objective || rawObj.goal || rawObj.task_description);
    if (!hasBatchEntries && hasSeedObjective) {
      const sRes = SprintPlanReducer.validateSeedManifest(rawObj);
      return { ok: sRes.ok, kind: "seed", manifest: null, seed: sRes.seed, error: sRes.error };
    }

    const mRes = SprintPlanReducer.validateManifest(rawObj);
    if (!mRes.ok && !hasBatchEntries) {
      const sFallback = SprintPlanReducer.validateSeedManifest(rawObj);
      if (sFallback.ok) return { ok: true, kind: "seed", manifest: null, seed: sFallback.seed, error: null };
    }
    return { ok: mRes.ok, kind: "manifest", manifest: mRes.manifest, seed: null, error: mRes.error };
  }

  /** Format a compact Mode B bottom-bar summary string for SPRINT blocks. */
  static formatCaptureChannelSummary(block) {
    if (!block) return "Code Block";
    if (block.isSprintOnlyBlock || (block.hasSprintBlock && block.channels.length === 1)) {
      const parsed = SprintPlanCardView.parseBlockSprintSpec(block);
      if (parsed.ok && parsed.kind === "seed") return "Mode B [SPRINT] · Stage-0 seed";
      const count = parsed.ok && Array.isArray(parsed.manifest?.batches) ? parsed.manifest.batches.length : 0;
      return count > 0 ? `Mode B [SPRINT] · ${count} batch(es)` : "Mode B [SPRINT] · manifest";
    }
    return `Mode B [${(block.channels || []).join("+")}] · ${(block.filePaths || []).length} file(s)`;
  }

  /** Builds lean workspace paths to pack when launching a Seed or Manifest card in a new tab. */
  static buildCardLaunchPackFiles({ kind = "manifest", manifest = null, seed = null, workspaceFiles = [] } = {}) {
    if (kind === "seed" && seed) return SprintController.buildSeedPackFiles({ seed, workspaceFiles });
    if (!manifest) return [];
    if (SprintContextGate.hasExplicitDataOnlyContextBypass(manifest)) {
      return SprintContextGate.buildHandoffPackFiles({ plan: manifest, remainingManifest: manifest, workspaceFiles });
    }
    const existingRels = SprintController._collectExistingDiskRels(workspaceFiles);
    const hasWsInventory = existingRels.size > 0;
    const files = [];
    const addIfAvailable = (relPath) => {
      const norm = SprintPlanReducer.normalizeRelPath(relPath);
      if (norm && !files.includes(norm) && (!hasWsInventory || existingRels.has(norm))) files.push(norm);
    };
    for (const docRel of ["AGENTS.md", "config/prompts/profiles/gemini_web.md", "WORKSPACE_INTERFACE.md", "WORKSPACE_INVENTORY.md"]) {
      addIfAvailable(docRel);
    }
    const targetProjects = new Set((manifest.target_projects || []).map((p) => String(p || "").trim()).filter(Boolean));
    for (const batch of manifest.batches || []) {
      for (const rel of batch.expected_files || []) {
        const norm = SprintPlanReducer.normalizeRelPath(rel);
        if (norm.includes("/")) targetProjects.add(norm.split("/", 1)[0]);
      }
    }
    for (const proj of targetProjects) {
      if (!proj || NON_INTERFACE_PROJECTS.has(proj)) continue;
      for (const leaf of ["AGENTS.md", "INTERFACE.md", "INVENTORY.md"]) addIfAvailable(`${proj}/docs/${leaf}`);
    }
    for (const ctxRel of manifest.context_files || []) {
      const n = SprintPlanReducer.normalizeRelPath(ctxRel);
      if (SprintController._isPackableContextRel(n, existingRels) && !files.includes(n)) files.push(n);
    }
    if (hasWsInventory) {
      for (const batch of manifest.batches || []) {
        for (const rel of batch.expected_files || []) {
          const norm = SprintPlanReducer.normalizeRelPath(rel);
          if (norm && existingRels.has(norm)) addIfAvailable(norm);
        }
      }
    }
    return files;
  }

  /** Returns true when block is superseded by a newer [SPRINT] card or active sprint in this chat. */
  static isSprintBlockSuperseded(renderer, block, parsedSpec = null) {
    if (!block) return false;
    if (block.superseded === true) return true;
    const parsed = parsedSpec || SprintPlanCardView.parseBlockSprintSpec(block);
    if (!parsed || !parsed.ok) return false;
    const cardSprintId = parsed.kind === "seed" ? parsed.seed.sprint_id : parsed.manifest.sprint_id;
    const ctrl = renderer?.sprintController || null;
    const turns = ctrl && typeof ctrl.getTurns === "function" ? ctrl.getTurns() || [] : [];
    let latestSprintBlockId = null;
    for (const turn of turns) {
      for (const cand of turn?.captureBlocks || []) {
        const hasSp = Boolean(cand && (cand.hasSprintBlock || (Array.isArray(cand.channels) && cand.channels.includes("SPRINT"))));
        if (hasSp && SprintPlanCardView.parseBlockSprintSpec(cand).ok) latestSprintBlockId = cand.blockId;
      }
    }
    if (latestSprintBlockId && block.blockId && latestSprintBlockId !== block.blockId) return true;
    const activePlanId = ctrl?.state?.plan ? ctrl.state.plan.sprint_id : "";
    return Boolean(activePlanId && cardSprintId && activePlanId !== cardSprintId && ctrl.isActiveOrPaused());
  }

  static _renderPrompt(renderer, templateKey, vars = {}) {
    if (typeof renderer?._renderLaunchPromptTemplate === "function") {
      return renderer._renderLaunchPromptTemplate(templateKey, vars);
    }
    if (renderer?.injector && typeof renderer.injector.renderPrompt === "function") {
      const rendered = renderer.injector.renderPrompt(templateKey, vars);
      if (rendered && rendered.trim()) return rendered;
    }
    const fallback = PromptAttachmentInjector.renderPromptTemplate(templateKey, vars, null);
    if (fallback && fallback.trim()) return fallback;
    return templateKey === "sprint_design"
      ? SprintArchetypeHelper.buildFallbackDesignPrompt(vars.TASK_DESCRIPTION || "")
      : fallback;
  }

  /** Packs workspace context files via hodo bridge for a new-tab Seed or Manifest card launch. */
  static async packCardLaunchSpecs(renderer, parsed, bridge) {
    let wsFiles = [];
    if (bridge && typeof bridge.listWorkspaceFiles === "function") {
      try {
        const wfRes = await bridge.listWorkspaceFiles();
        if (wfRes?.ok && Array.isArray(wfRes.data?.files)) wsFiles = wfRes.data.files;
      } catch (_) {}
    }
    if (wsFiles.length === 0) {
      wsFiles = typeof renderer?.sprintController?.getWorkspaceFiles === "function"
        ? renderer.sprintController.getWorkspaceFiles() || []
        : Array.isArray(renderer?.injector?.workspaceFiles) ? renderer.injector.workspaceFiles : [];
    }
    const packInputs = SprintPlanCardView.buildCardLaunchPackFiles({
      kind: parsed.kind, manifest: parsed.manifest, seed: parsed.seed, workspaceFiles: wsFiles,
    });
    if (packInputs.length === 0) return [];
    if (!bridge || typeof bridge.packFiles !== "function") throw new Error("hodo bridge unavailable for POST /pack.");
    const rawSprintId = parsed.kind === "seed" ? parsed.seed.sprint_id : parsed.manifest.sprint_id;
    const safeSlug = String(rawSprintId || "sprint").replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 40) || "sprint";
    const packSuffix = parsed.kind === "seed" ? "seed_launch_pack.txt" : "launch_pack.txt";
    const packName = `${safeSlug}_${packSuffix}`.replace(/[^A-Za-z0-9_.-]+/g, "_");
    const packRes = await bridge.packFiles({ files: packInputs, mode: "pack", packName });
    if (!packRes?.ok || !Array.isArray(packRes.data?.file_specs)) {
      throw new Error(`New-tab sprint pack failed: ${packRes?.error || "invalid /pack response"}`);
    }
    return packRes.data.file_specs;
  }

  /** Builds the outgoing launch prompt and seedSprintState payload for a Seed or Manifest card. */
  static buildCardLaunchHandoff(renderer, parsed) {
    if (parsed.kind === "seed") {
      const seed = parsed.seed;
      const isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(seed);
      const gear = SprintPlanReducer.normalizeGear(seed.gear, "HIGH") || "HIGH";
      const tplKey = SprintArchetypeHelper.selectSeedTemplateKey(seed);
      const rawPlanPrompt = SprintPlanCardView._renderPrompt(renderer, tplKey, {
        TASK_DESCRIPTION: SprintController.buildSeedTaskDescription(seed),
      });
      const launchPrompt = `[${gear}]\n\n${GemxConfig.stripLeadingGearTag(rawPlanPrompt).trim()}`;
      return {
        gear, shouldSend: !isDesign, launchPrompt, displayTitle: seed.title,
        seedSprintState: {
          seedManifest: seed, autonomyMode: isDesign ? "manual" : seed.autonomy_mode || "yolo",
          yoloAutoStart: isDesign ? false : undefined, maxDiscoveryTurns: seed.max_discovery_turns,
          manualActions: Array.isArray(seed.manual_actions) ? seed.manual_actions.slice() : [],
          seedPrompt: launchPrompt, nextGear: gear, gear,
        },
      };
    }
    const plan = SprintPlanReducer.createRuntimePlan(parsed.manifest);
    const isDesign = SprintArchetypeHelper.isDesignBlockedForYolo(plan);
    const remainingManifest = SprintPlanReducer.buildRemainingManifest(plan, { startIndex: 0 });
    const firstBatch = plan.batches[0];
    const gear = firstBatch.gear || "MED";
    const launchPrompt = SprintPlanCardView._renderPrompt(renderer, "sprint_handoff_new_chat", {
      NEXT_GEAR: gear, SPRINT_ID: plan.sprint_id, SPRINT_TITLE: plan.title,
      COMPLETED_BATCHES_SUMMARY: "Turn-0 [SPRINT] card launch",
      REMAINING_SPRINT_JSON: JSON.stringify(remainingManifest, null, 2),
      NEXT_BATCH_ID: firstBatch.id, NEXT_BATCH_TITLE: firstBatch.title,
      NEXT_EXPECTED_FILES_BULLETS: firstBatch.expected_files.map((f) => "  - `" + f + "`").join("\n"),
      NEXT_BATCH_PROMPT: firstBatch.prompt,
    });
    return {
      gear, shouldSend: !isDesign, launchPrompt, displayTitle: plan.title,
      seedSprintState: {
        plan, completedBatchIds: [],
        manualActions: Array.isArray(plan.manual_actions) ? plan.manual_actions.slice() : [],
        autonomyMode: isDesign ? "manual" : "yolo",
        yoloAutoStart: isDesign ? false : Boolean(renderer?.sprintController?.yoloAutoStart),
        handoffPrompt: launchPrompt, nextGear: gear,
      },
    };
  }

  /** Pack context files and launch a Seed or Manifest card in a fresh tab or window. */
  static async launchSprintCardInNewTab(renderer, block, opts = {}) {
    const parsed = SprintPlanCardView.parseBlockSprintSpec(block);
    if (!parsed.ok) throw new Error(parsed.error || "Invalid [SPRINT] card payload.");
    const specId = parsed.kind === "seed" ? parsed.seed.sprint_id : parsed.manifest.sprint_id;
    const guard = await SprintDuplicateLaunchGuard.guardHudCardAction(renderer, block, specId, "new_tab", opts);
    if (guard.blocked) return guard;
    const bid = String(block?.blockId || "");
    const trackLock = Boolean(opts?.forceRelaunch && bid && !renderer._launchingBlockIds?.has(bid));
    if (trackLock) {
      renderer._launchingBlockIds.add(bid);
      renderer.onDecorateBlocks?.();
    }
    try {
      const bridge = renderer._resolveBridge?.() || renderer.bridge || renderer.sprintController?.bridge || null;
      const messenger = renderer._resolveRuntimeMessenger?.() || renderer.runtimeMessenger || renderer.sprintController?.runtimeMessenger || null;
      if (typeof messenger !== "function") throw new Error("Extension background relay unavailable for new-tab sprint launch.");
      if (typeof renderer.injector?.refreshCanonicalPrompts === "function") await renderer.injector.refreshCanonicalPrompts();
      const fileSpecs = await SprintPlanCardView.packCardLaunchSpecs(renderer, parsed, bridge);
      const { gear, shouldSend, launchPrompt, displayTitle, seedSprintState } = SprintPlanCardView.buildCardLaunchHandoff(renderer, parsed);
      const spawnOpts = renderer.windowBoundsCtrl ? await renderer.windowBoundsCtrl.resolveSpawnPayload(opts) : {};
      const relayRes = await messenger({
        type: GemxConfig.MSG.EXECUTE_SPRINT_HANDOFF, gear, shouldSend, fileSpecs, prompt: launchPrompt, seedSprintState, ...spawnOpts,
      });
      const heldForPicker = Boolean(
        relayRes && (relayRes.accountMismatch || relayRes.quotaDowngraded ||
          relayRes.statusCode === GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED ||
          relayRes.statusCode === GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI)
      );
      if (!relayRes || (!relayRes.ok && !heldForPicker)) {
        throw new Error(relayRes?.error || "Failed to launch sprint in new Gemini tab.");
      }
      const tabLabel = relayRes.tabId || "?";
      if (relayRes.accountMismatch) renderer.onNotify?.(`⚠️ Account mismatch in Tab #${tabLabel} — '${displayTitle}' staged unsent.`, true);
      else if (heldForPicker) renderer.onNotify?.(`⚠️ Staged '${displayTitle}' in Tab #${tabLabel} unsent — review picker toast in new tab.`, true);
      else renderer.onNotify?.(`🔀 Launched '${displayTitle}' in fresh Tab #${tabLabel}.`, false);
      return {
        ok: true, kind: parsed.kind, tabId: relayRes.tabId || null,
        sent: Boolean(relayRes.sent), statusCode: relayRes.statusCode || null, quotaDowngraded: Boolean(relayRes.quotaDowngraded),
      };
    } finally {
      if (trackLock) {
        renderer._launchingBlockIds.delete(bid);
        renderer.onDecorateBlocks?.();
      }
    }
  }

  static _insertAfterNode(parentEl, refEl, newEl) {
    if (!parentEl) return;
    if (refEl && refEl.parentNode === parentEl) parentEl.insertBefore(newEl, refEl.nextSibling);
    else parentEl.appendChild(newEl);
  }

  static _createPlanCardActionBuilders(renderer, block, ctrl, isLaunching) {
    const doc = renderer.doc;
    return {
      buildSupersededPill: () => {
        const pill = Object.assign(doc.createElement("span"), {
          textContent: "SUPERSEDED",
          title: "A newer SPRINT manifest or active sprint supersedes this earlier card",
        });
        pill.setAttribute("data-sprint-superseded", block.blockId);
        pill.style.cssText = CARD_STYLES.PILL_SUPERSEDED;
        return pill;
      },
      buildCardResumeBtn: (txt, tip) => {
        const resumeBtn = Object.assign(doc.createElement("button"), {
          type: "button", disabled: Boolean(ctrl?._resumePending), textContent: txt, title: tip,
        });
        resumeBtn.setAttribute("data-sprint-resume", block.blockId);
        resumeBtn.style.cssText = CARD_STYLES.BTN_RESUME;
        resumeBtn.addEventListener("click", () => renderer._triggerResumeAction?.(resumeBtn, "Sprint resume error"));
        return resumeBtn;
      },
      buildLaunchNewTabBtn: () => {
        const launchBtn = Object.assign(doc.createElement("button"), {
          type: "button", disabled: isLaunching,
          textContent: isLaunching ? "📦 Launching…" : "🔀 Launch in New Tab",
          title: "Pack declared context_files plus target project interfaces via hodo and launch this sprint in a fresh Gemini tab without mutating this tab's SprintController state",
        });
        launchBtn.setAttribute("data-sprint-launch-new-tab", block.blockId);
        launchBtn.style.cssText = CARD_STYLES.BTN_LAUNCH_BASE + (isLaunching ? "cursor:not-allowed;opacity:0.65;" : "cursor:pointer;opacity:1;");
        launchBtn.addEventListener("click", async () => {
          if (renderer._launchingBlockIds?.has(block.blockId)) return;
          renderer._launchingBlockIds?.add(block.blockId);
          renderer.onDecorateBlocks?.();
          try {
            await SprintPlanCardView.launchSprintCardInNewTab(renderer, block);
          } catch (err) {
            renderer.onNotify?.(`New-tab launch error: ${err?.message || String(err)}`, true);
          } finally {
            renderer._launchingBlockIds?.delete(block.blockId);
            renderer.onDecorateBlocks?.();
          }
        });
        return launchBtn;
      },
    };
  }

  static _mountSprintCardHeader(renderer, panel, block, spec, ctx, cfg) {
    const doc = renderer.doc;
    panel.style.borderColor = ctx.isSuperseded ? "#64748b" : cfg.borderColor;
    const hdrRow = doc.createElement("div");
    hdrRow.style.cssText = CARD_STYLES.HDR_ROW;
    const leftTitle = doc.createElement("div");
    leftTitle.style.cssText = CARD_STYLES.LEFT_TITLE;
    const titleLine = doc.createElement("div");
    titleLine.style.cssText = CARD_STYLES.TITLE_LINE;
    const hStrong = Object.assign(doc.createElement("strong"), { textContent: cfg.headingText });
    hStrong.style.cssText = ctx.isSuperseded ? "color:#94a3b8;font-size:12px;" : `${cfg.headingColor};font-size:12px;`;
    titleLine.appendChild(hStrong);
    const kindBadge = SprintArchetypeHelper.createKindBadgeEl(doc, spec);
    if (kindBadge) titleLine.appendChild(kindBadge);
    const subMeta = Object.assign(doc.createElement("span"), { title: cfg.subMetaTitle, textContent: cfg.subMetaText });
    subMeta.setAttribute("data-sprint-submeta", block.blockId);
    subMeta.style.cssText = CARD_STYLES.SUB_META;
    leftTitle.appendChild(titleLine);
    leftTitle.appendChild(subMeta);
    hdrRow.appendChild(leftTitle);

    const btnRow = doc.createElement("div");
    btnRow.style.cssText = CARD_STYLES.BTN_ROW;
    if (ctx.isSuperseded) btnRow.appendChild(ctx.buildSupersededPill());
    if (ctx.isSameSprint && ctx.ctrl && (ctx.ctrl.isPaused() || SprintController.isHaltedStatus(ctx.ctrlStatus))) {
      btnRow.appendChild(ctx.buildCardResumeBtn(cfg.resumeText, cfg.resumeTitle));
    }
    btnRow.appendChild(ctx.buildLaunchNewTabBtn());
    const startBtn = Object.assign(doc.createElement("button"), {
      type: "button", disabled: ctx.isBusy, textContent: cfg.startText, title: cfg.startTitle,
    });
    startBtn.setAttribute("data-sprint-start", block.blockId);
    startBtn.style.cssText = CARD_STYLES.BTN_START_BASE + (ctx.isBusy ? "cursor:not-allowed;opacity:0.65;" : "cursor:pointer;opacity:1;");
    startBtn.addEventListener("click", () => cfg.onStart(startBtn));
    btnRow.appendChild(startBtn);
    hdrRow.appendChild(btnRow);
    panel.appendChild(hdrRow);
  }

  static _renderSeedCardBody(renderer, panel, seed, block, ctx) {
    SprintPlanCardView._mountSprintCardHeader(renderer, panel, block, seed, ctx, {
      borderColor: "#38bdf8",
      headingText: `🌱 Stage-0 Sprint Seed: ${seed.title}`,
      headingColor: "color:#7dd3fc",
      subMetaTitle: seed.context_files.length > 0 ? "Seed context_files:\n" + seed.context_files.join("\n") : "Uses lean target project interfaces and inventories",
      subMetaText: `id: ${seed.sprint_id} · gear: [${seed.gear}] · discovery <= ${seed.max_discovery_turns} turn(s) · projects: ${seed.target_projects.join(", ")} · ${seed.context_files.length} context file(s)`,
      resumeText: "▶ Resume Discovery",
      resumeTitle: "Resume paused Stage-0 discovery in this tab",
      startText: ctx.isSameSprint && ctx.isBusy ? "🔎 Discovering…" : "🔎 Start Seed Discovery",
      startTitle: "Run Stage-0 bounded discovery and Turn-0 SPRINT planning in this chat tab",
      onStart: (startSeedBtn) => {
        if (!renderer.sprintController) return undefined;
        startSeedBtn.disabled = true;
        return SprintDuplicateLaunchGuard.guardHudCardAction(renderer, block, seed.sprint_id, "in_tab", {
          onAllowed: () => renderer.sprintController.startSeedDiscovery(seed),
        })
          .catch((err) => { renderer.onNotify?.(`Seed start error: ${err.message}`, true); })
          .finally(() => {
            startSeedBtn.disabled = Boolean(renderer.sprintController?.isRunning?.());
            renderer.syncHudState?.();
            renderer.onDecorateBlocks?.();
          });
      },
    });
    const objDiv = renderer.doc.createElement("div");
    objDiv.style.cssText = CARD_STYLES.OBJ_BOX;
    objDiv.textContent = seed.prompt.length > 260 ? `${seed.prompt.slice(0, 259)}…` : seed.prompt;
    panel.appendChild(objDiv);
  }

  static _renderManifestCardBody(renderer, panel, manifest, block, ctx) {
    const runtimePreview = SprintPlanReducer.createRuntimePlan(manifest);
    const isRestart = ctx.isSameSprint && (ctx.ctrlStatus === SprintController.STATUS.COMPLETED || ctx.ctrlStatus === SprintController.STATUS.STOPPED);
    SprintPlanCardView._mountSprintCardHeader(renderer, panel, block, manifest, ctx, {
      borderColor: "#10b981",
      headingText: `🏁 Safe-Branch Sprint Plan: ${manifest.title}`,
      headingColor: "color:#6ee7b7",
      subMetaTitle: runtimePreview.authorizedControlPlaneFiles.length > 0 ? "Turn-0 pre-authorized paths:\n" + runtimePreview.authorizedControlPlaneFiles.join("\n") : "Zero pre-authorized paths",
      subMetaText: `id: ${manifest.sprint_id} · ${manifest.batches.length} batch(es) · projects: ${manifest.target_projects.join(", ")} · ${runtimePreview.authorizedControlPlaneFiles.length} pre-authorized path(s)`,
      resumeText: "▶ Resume Sprint",
      resumeTitle: "Resume this paused sprint from its current batch",
      startText: ctx.isSameSprint && ctx.isBusy ? "🚀 Sprint Running…" : isRestart ? "🔄 Restart Auto-Sprint" : "🚀 Start Auto-Sprint",
      startTitle: "Execute all declared batches sequentially with automatic hodo apply, Seatbelt unit tests, and 3-round scientific repair",
      onStart: (startBtn) => {
        const ctrl = renderer.sprintController;
        if (!ctrl) return undefined;
        startBtn.disabled = true;
        const prevDetail = ctrl.state?.statusDetail || "";
        if (ctrl.state && !ctrl.isRunning()) {
          ctrl.state.statusDetail = `Starting sprint '${manifest.title}'…`;
          renderer.syncHudState?.();
        }
        return SprintDuplicateLaunchGuard.guardHudCardAction(renderer, block, manifest.sprint_id, "in_tab", {
          onAllowed: () => ctrl.startSprintFromBlock(block),
        })
          .then((res) => {
            if (res?.blocked && ctrl.state && !ctrl.isRunning()) ctrl.state.statusDetail = prevDetail;
            return res;
          })
          .catch((err) => {
            if (ctrl.state && !ctrl.isRunning()) ctrl.state.statusDetail = prevDetail;
            renderer.onNotify?.(`Sprint start error: ${err.message}`, true);
          })
          .finally(() => {
            startBtn.disabled = Boolean(ctrl.isRunning?.());
            renderer.syncHudState?.();
            renderer.onDecorateBlocks?.();
          });
      },
    });
    const listWrap = renderer.doc.createElement("div");
    listWrap.style.cssText = CARD_STYLES.BATCH_LIST;
    const batchesToShow = ctx.isSameSprint && ctx.ctrl?.state?.plan ? ctx.ctrl.state.plan.batches : manifest.batches;
    batchesToShow.forEach((b, idx) => {
      const rowState = ctx.isSuperseded ? "QUEUED" : SprintBatchTableView.resolveBatchRowVisualState(ctx.ctrl, manifest.sprint_id, b.id, idx);
      const row = renderer.doc.createElement("div");
      row.setAttribute("data-sprint-batch-row", b.id);
      const rowBg = rowState === "ACTIVE" ? "rgba(14,116,144,0.3)" : rowState === "DONE" ? "rgba(22,163,74,0.16)" : "rgba(30,41,59,0.6)";
      row.style.cssText = `${CARD_STYLES.BATCH_ROW_BASE}background:${rowBg};`;
      const icon = rowState === "DONE" ? "✅" : rowState === "SKIPPED" ? "⏭️" : rowState === "ACTIVE" ? "▶️" : "⏳";
      const left = Object.assign(renderer.doc.createElement("span"), { textContent: `${icon} Batch ${b.id} [${b.gear}]: ${b.title}` });
      left.style.cssText = CARD_STYLES.BATCH_LEFT;
      const right = Object.assign(renderer.doc.createElement("span"), {
        title: b.expected_files.join("\n"),
        textContent: `${b.expected_files.length} file(s) · ${b.run_tests !== false ? "tests ON" : "docs only"}`,
      });
      right.style.cssText = CARD_STYLES.BATCH_RIGHT;
      row.appendChild(left);
      row.appendChild(right);
      listWrap.appendChild(row);
    });
    panel.appendChild(listWrap);
  }

  /** Render an in-page Mode B SPRINT card with superseded and launch guards. */
  static renderSprintPlanCard(renderer, block, bottomBar, barScope) {
    if (!renderer || !block || !bottomBar || !barScope || !renderer.doc) return null;
    const hasSprint = Boolean(block.hasSprintBlock || (Array.isArray(block.channels) && block.channels.includes("SPRINT")));
    let panel = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-sprint="${block.blockId}"]`) : null;
    if (!hasSprint) {
      if (panel) panel.remove();
      return null;
    }
    const parsed = SprintPlanCardView.parseBlockSprintSpec(block);
    const isSuperseded = SprintPlanCardView.isSprintBlockSuperseded(renderer, block, parsed);
    const ctrl = renderer.sprintController;
    const ctrlStatus = ctrl ? ctrl.state.status : SprintController.STATUS.IDLE;
    const activeSprintId = ctrl?.state?.plan ? ctrl.state.plan.sprint_id : ctrl?.state?.seedManifest ? ctrl.state.seedManifest.sprint_id : "";
    const specObj = parsed.ok ? (parsed.kind === "seed" ? parsed.seed : parsed.manifest) : null;
    const cardSprintId = specObj ? specObj.sprint_id : "";
    const isSameSprint = Boolean(!isSuperseded && parsed.ok && cardSprintId && activeSprintId === cardSprintId);
    const isBusy = Boolean(ctrl && (ctrl.isRunning() || ctrl._resumePending));
    const isLaunching = Boolean(renderer._launchingBlockIds?.has(block.blockId));
    const renderSig = [
      parsed.ok ? "1" : "0", parsed.kind || "manifest", SprintArchetypeHelper.resolveKind(specObj, "impl"), parsed.error || "", cardSprintId,
      parsed.ok && parsed.kind === "manifest" ? parsed.manifest.batches.map((b) => b.id).join(",") : "",
      isSameSprint ? ctrlStatus : "OTHER", isSameSprint && ctrl?.getCurrentBatch?.() ? ctrl.getCurrentBatch().id : "",
      isSameSprint && Array.isArray(ctrl?.state?.completedBatchIds) ? ctrl.state.completedBatchIds.join(",") : "",
      isSameSprint && Array.isArray(ctrl?.state?.skippedBatchIds) ? ctrl.state.skippedBatchIds.join(",") : "",
      ctrl?.yoloAutoStart ? "yolo1" : "yolo0", isLaunching ? "launch1" : "launch0",
      isSuperseded ? "superseded1" : "superseded0", ctrl?._resumePending ? "res1" : "res0",
      SprintDuplicateLaunchGuard.getCardGuardSig(renderer, block.blockId),
    ].join("#");
    if (panel && panel.getAttribute("data-render-sig") === renderSig) return panel;
    if (!panel) {
      panel = renderer.doc.createElement("div");
      panel.setAttribute("data-gemx-injected", "1");
      panel.setAttribute("data-gemx-sprint", block.blockId);
      panel.style.cssText = CARD_STYLES.PANEL;
      SprintPlanCardView._insertAfterNode(bottomBar.parentNode || barScope, bottomBar, panel);
    }
    panel.setAttribute("data-render-sig", renderSig);
    panel.innerHTML = "";
    if (!parsed.ok) {
      panel.style.borderColor = "#ef4444";
      const errDiv = Object.assign(renderer.doc.createElement("div"), { textContent: `⚠️ Invalid [SPRINT] Manifest: ${parsed.error || "parse error"}` });
      errDiv.style.cssText = CARD_STYLES.ERR_TEXT;
      panel.appendChild(errDiv);
      return panel;
    }
    const ctx = {
      ctrl, ctrlStatus, isSuperseded, isSameSprint, isBusy,
      ...SprintPlanCardView._createPlanCardActionBuilders(renderer, block, ctrl, isLaunching),
    };
    if (parsed.kind === "seed" && parsed.seed) SprintPlanCardView._renderSeedCardBody(renderer, panel, parsed.seed, block, ctx);
    else SprintPlanCardView._renderManifestCardBody(renderer, panel, parsed.manifest, block, ctx);
    SprintDuplicateLaunchGuard.renderCardGuardBanner(renderer, panel, block, () =>
      parsed.kind === "seed" ? ctrl?.startSeedDiscovery(parsed.seed) : ctrl?.startSprintFromBlock(block)
    );
    return panel;
  }

  static _resolveSprintUpdateBadgeState(renderer, block, parsedList, bottomBar = null) {
    const bid = String(block?.blockId || "").trim();
    const ctrl = renderer?.sprintController || null;
    if (parsedList.some((r) => !r || !r.ok || !r.update)) {
      const bad = parsedList.find((r) => !r || !r.ok);
      return { state: "rejected", reason: bad?.error || "schema error" };
    }
    const explicitSt = String(block?.sprintUpdateStatus || "").trim().toLowerCase();
    if (explicitSt === "rejected") return { state: "rejected", reason: String(block?.sprintUpdateError || "rejected") };
    const rejReason =
      (bid && ctrl?._rejectedSprintUpdateBlocks instanceof Map && ctrl._rejectedSprintUpdateBlocks.get(bid)) ||
      (bid && ctrl?.state?.rejectedSprintUpdateBlocks?.[bid]) || "";
    if (rejReason) return { state: "rejected", reason: String(rejReason) };

    const isApplied = Boolean(
      explicitSt === "applied" ||
        (bid && ctrl?._appliedSprintUpdateBlockIds instanceof Set && ctrl._appliedSprintUpdateBlockIds.has(bid)) ||
        (bid && Array.isArray(ctrl?.state?.appliedSprintUpdateBlockIds) && ctrl.state.appliedSprintUpdateBlockIds.includes(bid)) ||
        (bid && ctrl?.appliedBlockIds instanceof Set && ctrl.appliedBlockIds.has(bid)) ||
        (bid && typeof ctrl?._hasBlockApplied === "function" && ctrl._hasBlockApplied(bid)) ||
        (bid && Array.isArray(ctrl?.state?.appliedBlockIds) && ctrl.state.appliedBlockIds.includes(bid))
    );
    if (isApplied) return { state: "applied", reason: "" };

    const barTxt = String(bottomBar?.textContent || "");
    if ((bid && ctrl?._quarantinedBlockIds instanceof Set && ctrl._quarantinedBlockIds.has(bid)) || /Quarantined|Blocked|Conflict/i.test(barTxt)) {
      return { state: "rejected", reason: "blocked by pre-write gate" };
    }
    if (ctrl?.hasPlan?.() && ctrl.state?.plan) {
      let simPlan = ctrl.state.plan;
      for (const item of parsedList) {
        const preview = SprintPlanReducer.applyUpdate(simPlan, item.update);
        if (!preview.ok) return { state: "rejected", reason: preview.error || "rejected" };
        simPlan = preview.plan;
      }
    }
    return { state: "pending", reason: "" };
  }

  static _formatUpdateLineSummary(u, palette, statusMeta) {
    let summary = `${palette.tag} · 🔀 [SPRINT_UPDATE] ${u.op}`;
    if (u.op === "split_current") {
      const insIds = u.insert_batches.map((b) => b.id).join(", ");
      summary += insIds ? ` -> current re-scoped to ${u.current_batch.id}; queued [${insIds}]` : ` -> current re-scoped to ${u.current_batch.id}`;
    } else if (u.op === "append_manual_actions") {
      summary += ` -> +${(u.append_manual_actions || []).length} manual action(s)`;
    } else {
      const bIds = (u.batches || []).map((b) => b.id).join(", ");
      summary += bIds ? ` -> [${bIds}]` : " -> cleared remaining tail";
    }
    if (u.reason) summary += ` · ${u.reason}`;
    if (statusMeta.state === "rejected" && statusMeta.reason) summary += ` (${statusMeta.reason})`;
    return summary;
  }

  /** Renders an inline badge summarizing dynamic [SPRINT_UPDATE] queue or action mutations. */
  static renderSprintUpdateBadge(renderer, block, bottomBar, barScope) {
    if (!renderer || !block || !bottomBar || !barScope || !renderer.doc) return null;
    const payloads = Array.isArray(block.sprintUpdatePayloads) ? block.sprintUpdatePayloads : [];
    const hasUpdate = Boolean(block.hasSprintUpdateBlock && payloads.length > 0);
    let badge = typeof barScope.querySelector === "function" ? barScope.querySelector(`[data-gemx-sprint-update="${block.blockId}"]`) : null;
    if (!hasUpdate) {
      if (badge) badge.remove();
      return null;
    }
    const parsedList = payloads.map((raw) => SprintPlanReducer.validateUpdate(raw));
    const statusMeta = SprintPlanCardView._resolveSprintUpdateBadgeState(renderer, block, parsedList, bottomBar);
    const sig =
      `${statusMeta.state}:${statusMeta.reason}::` +
      parsedList
        .map((r) => {
          if (!r.ok) return `ERR:${r.error}`;
          const curId = r.update.current_batch ? r.update.current_batch.id : "";
          const bIds = (r.update.insert_batches || r.update.batches || []).map((b) => b.id).join(",");
          const actCount = (r.update.append_manual_actions || []).length;
          return [r.update.op, curId, bIds, String(actCount), r.update.reason || ""].join(":");
        })
        .join("##");
    if (badge && badge.getAttribute("data-render-sig") === sig) return badge;
    if (!badge) {
      badge = renderer.doc.createElement("div");
      badge.setAttribute("data-gemx-injected", "1");
      badge.setAttribute("data-gemx-sprint-update", block.blockId);
      SprintPlanCardView._insertAfterNode(bottomBar.parentNode || barScope, bottomBar, badge);
    }
    const palette = UPDATE_PALETTES[statusMeta.state] || UPDATE_PALETTES.pending;
    badge.style.cssText =
      `${CARD_STYLES.UPDATE_BADGE_BASE}background:${palette.bg};border:1px solid ${palette.border};color:${palette.fg};`;
    badge.setAttribute("data-sprint-update-state", statusMeta.state);
    badge.setAttribute("data-render-sig", sig);
    badge.innerHTML = "";
    for (const item of parsedList) {
      const line = renderer.doc.createElement("div");
      if (!item.ok || !item.update) {
        line.style.cssText = CARD_STYLES.ERR_TEXT;
        line.textContent = `${palette.tag} · ⚠️ Invalid [SPRINT_UPDATE]: ${item.error || "schema error"}`;
      } else {
        line.style.cssText = `${statusMeta.state === "rejected" ? "font-weight:700;" : "font-weight:600;"}color:${palette.lineFg};`;
        line.textContent = SprintPlanCardView._formatUpdateLineSummary(item.update, palette, statusMeta);
      }
      badge.appendChild(line);
    }
    return badge;
  }
}
