/**
 * Renders the Sprint Drawer 6-column batch queue table with an 8ch word-wrapping
 * Model column reflecting executed/escalated vs. planned routing.
 */

import { GemxConfig } from "./GemxConfig.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";

const TABLE_COLUMNS = Object.freeze(["#", "Batch", "Model", "Files", "State", "Actions"]);
const MODEL_COL_CLASS = "gx-col-model";
const ROW_CLASS_ACTIVE = "gx-batch-active";
const ROW_CLASS_DONE = "gx-batch-done";
const STYLE_ACTION_CELL = "display:flex;gap:4px;flex-wrap:wrap;";
const STYLE_ACTION_BTN = "padding:1px 5px;font-size:10px;";

const BATCH_ACTIONS = Object.freeze([
  Object.freeze(["start_here", "Start Here", "Set this batch as the current batch and reset repair counters"]),
  Object.freeze(["mark_done", "Mark Done", "Mark this batch DONE and advance current batch pointer if needed"]),
  Object.freeze(["skip_batch", "Skip Batch", "Mark this batch SKIPPED and advance current batch pointer if needed"]),
]);

const BATCH_TABLE_STYLES = [
  "tr.gx-batch-active td { background: rgba(14, 116, 144, 0.24); }",
  "tr.gx-batch-done td { color: #86efac; }",
  ".gx-tbl th.gx-col-model, .gx-tbl td.gx-col-model { box-sizing: content-box; width: 8ch; min-width: 8ch; max-width: 8ch; white-space: normal; word-break: normal; overflow-wrap: normal; line-height: 1.2; }",
].join("\n");

const NON_GEMINI_PROVIDERS = new Set(["gemma", "llama", "qwen", "claude", "ollama", "openai"]);

/** Renders the Sprint Drawer batch table, Model column formatting, and batch routing ledger. */
export class SprintBatchTableView {
  /** Returns Shadow-DOM CSS rules for batch row states and the 8ch Model column. */
  static getStyles() {
    return BATCH_TABLE_STYLES;
  }

  /** Records actual executed or escalated routing metadata onto controller state for batchId. */
  static recordBatchRouting(ctrlOrState, batchId, routing = null) {
    const id = String(batchId || "").trim();
    if (!id || !routing || typeof routing !== "object") return null;
    const st = ctrlOrState?.state && typeof ctrlOrState.state === "object" ? ctrlOrState.state : ctrlOrState;
    if (!st || typeof st !== "object") return null;
    if (!st.batchRouting || typeof st.batchRouting !== "object") st.batchRouting = {};
    const entry = {
      provider: String(routing.provider || "").trim().toLowerCase(),
      model: String(routing.model || "").trim(),
      modelSlug: String(routing.modelSlug || "").trim(),
      family: String(routing.family || "").trim().toLowerCase(),
      gear: String(routing.gear || "").trim().toUpperCase(),
      tier: String(routing.tier || "").trim().toLowerCase(),
      escalated: Boolean(routing.escalated),
      fallbackApplied: Boolean(routing.fallbackApplied),
    };
    st.batchRouting[id] = entry;
    return entry;
  }

  static _lookupSlashSpec(rawModel = "", rawSlug = "") {
    const slug = ModelTierExecutionHelper.slugifyModel(rawSlug || rawModel);
    if (!slug) return null;
    for (const models of Object.values(GemxConfig.SLASH_PROVIDER_MODELS || {})) {
      for (const spec of Object.values(models)) {
        if (spec.modelSlug === slug) return spec;
      }
    }
    return null;
  }

  /** Formats routing into lowercase '<model> <level>' for gemini or '<family> <model> <level>' otherwise. */
  static formatModelLabel(routing = null) {
    if (!routing || typeof routing !== "object") return "neon med";
    const rawModel = String(routing.model || routing.modelSlug || routing.modelKey || "").trim();
    const spec = SprintBatchTableView._lookupSlashSpec(rawModel, routing.modelSlug || "");
    const provider = String(
      routing.provider || spec?.provider ||
      (NON_GEMINI_PROVIDERS.has(String(routing.family || "").toLowerCase()) ? routing.family : "gemini")
    ).trim().toLowerCase();
    const family = String(
      routing.family || spec?.family || ModelTierExecutionHelper.extractModelFamily(rawModel) || ""
    ).trim().toLowerCase();
    const normGear = ModelTierExecutionHelper.normalizeGear(routing.gear || "");
    const levelToken = normGear && normGear !== "NONE" ? normGear.toLowerCase() : "";

    let modelToken = "";
    if (spec?.modelKey) {
      modelToken = spec.modelKey.toLowerCase();
    } else if (rawModel) {
      modelToken = rawModel.toLowerCase().replace(/^\d+(?:\.\d+)?[\s-]+/, "").trim();
    } else if (family) {
      modelToken = family;
    }

    if (provider && provider !== "gemini") {
      const famToken = family || provider;
      const strippedModel = modelToken.startsWith(famToken + " ")
        ? modelToken.slice(famToken.length).trim()
        : modelToken.startsWith(famToken + "-")
        ? modelToken.slice(famToken.length + 1).trim()
        : modelToken;
      return [famToken, strippedModel, levelToken].filter(Boolean).join(" ");
    }

    const baseModel = modelToken || "neon";
    return [baseModel, levelToken].filter(Boolean).join(" ");
  }

  /** Resolves visual row status (QUEUED, ACTIVE, DONE, or SKIPPED) for a plan batch. */
  static resolveBatchRowVisualState(ctrl, manifestSprintId, batchId, batchIdx) {
    if (!ctrl || !ctrl.hasPlan?.() || !ctrl.state?.plan || ctrl.state.plan.sprint_id !== manifestSprintId) {
      return "QUEUED";
    }
    if (String(batchId) === "0") return ctrl.state.plan.isStageZeroDiscovery ? "ACTIVE" : "DONE";
    if (new Set(ctrl.state.skippedBatchIds || []).has(batchId)) return "SKIPPED";
    if (new Set(ctrl.state.completedBatchIds || []).has(batchId) || ctrl.state.status === "COMPLETED") return "DONE";
    const activeBatch = ctrl.getCurrentBatch?.();
    if (activeBatch && activeBatch.id === batchId) return "ACTIVE";
    return batchIdx < (Number(ctrl.state.plan.currentBatchIndex) || 0) ? "DONE" : "QUEUED";
  }

  /** Resolves actual executed/escalated routing for ACTIVE/DONE rows or planned routing for QUEUED rows. */
  static resolveBatchRowRouting(ctrl, st, batch, rowState = "QUEUED") {
    const bid = String(batch?.id || "").trim();
    const recorded = bid && st?.batchRouting && typeof st.batchRouting === "object" ? st.batchRouting[bid] : null;
    if ((rowState === "ACTIVE" || rowState === "DONE") && recorded && (recorded.model || recorded.gear)) {
      return { ...recorded, source: "executed" };
    }
    const plan = st?.plan || null;
    const isActive = rowState === "ACTIVE";
    const lastOut = isActive ? st?.lastOutbound || null : null;
    if (isActive && lastOut && (lastOut.model || lastOut.modelSlug)) {
      const gear = ModelTierExecutionHelper.normalizeGear(lastOut.gear || batch?.gear || "");
      return {
        provider: lastOut.provider || "",
        model: lastOut.model || lastOut.modelSlug,
        modelSlug: lastOut.modelSlug || ModelTierExecutionHelper.slugifyModel(lastOut.model || ""),
        family: lastOut.family || ModelTierExecutionHelper.extractModelFamily(lastOut.model || lastOut.modelSlug || ""),
        gear,
        escalated: Boolean(lastOut.escalated),
        fallbackApplied: Boolean(lastOut.fallbackApplied),
        source: "executed",
      };
    }
    const strikes = isActive ? ModelTierExecutionHelper.countRepairStrikes(st || {}) : 0;
    const rOpts = {
      activeModel: st?.activeModel || "",
      baselineModel: st?.baselineModel || "",
      tierConfig: st?.tierConfig || ctrl?.bridge?.lastStatusData?.model_tiers || null,
      kind: batch?.kind || plan?.kind || "impl",
      isBatchStep: String(batch?.id || "") !== "0",
      freshChat: !st?.activeModel,
      repairStrikes: strikes,
      neonQuotaExhausted: Boolean(isActive && st?.neonQuotaExhausted),
    };
    const spec = {
      tier: batch?.tier || (!batch?.gear && plan?.tier ? plan.tier : ""),
      model: batch?.model || plan?.model || "",
      gear: batch?.gear || "",
      kind: rOpts.kind,
      prompt: typeof batch?.prompt === "string" ? batch.prompt : "",
    };
    const resolved = strikes >= ModelTierExecutionHelper.REPAIR_ESCALATION_STRIKES
      ? ModelTierExecutionHelper.escalateOneTier(spec, { ...rOpts, steps: strikes - 1 })
      : ModelTierExecutionHelper.resolveBatchRouting(spec, rOpts);
    return { ...resolved, source: isActive || rowState === "DONE" ? "executed" : "planned" };
  }

  static _formatModelTooltip(routing) {
    const prefix = routing?.source === "executed" ? "Executed" : "Planned";
    const base = [routing?.model || "", routing?.gear || ""].filter(Boolean).join(" ").trim() || "4 Neon MED";
    const tags = [];
    if (routing?.escalated) tags.push("escalated");
    if (routing?.fallbackApplied) tags.push("fallback");
    return tags.length > 0 ? `${prefix}: ${base} (${tags.join(", ")})` : `${prefix}: ${base}`;
  }

  static _formatRowStateLabel(rowState) {
    if (rowState === "DONE") return "✓ DONE";
    if (rowState === "SKIPPED") return "⏭ SKIPPED";
    if (rowState === "ACTIVE") return "▶ ACTIVE";
    return "⏳ QUEUED";
  }

  static _buildActionButtonsCell(doc, ctrl, batch, onMutateDone, onNotify) {
    const tdActions = doc.createElement("td");
    tdActions.style.cssText = STYLE_ACTION_CELL;
    for (const [act, lbl, tip] of BATCH_ACTIONS) {
      const btn = Object.assign(doc.createElement("button"), {
        type: "button", className: "gx-btn", textContent: lbl, title: tip,
      });
      btn.style.cssText = STYLE_ACTION_BTN;
      btn.setAttribute("data-batch-action", act);
      btn.setAttribute("data-batch-id", batch.id);
      btn.addEventListener("click", async () => {
        if (!ctrl || typeof ctrl.mutateSprintBatch !== "function") return;
        try {
          btn.disabled = true;
          const mRes = await ctrl.mutateSprintBatch(act, batch.id);
          if (mRes && !mRes.ok && typeof onNotify === "function") {
            onNotify(mRes.error || "Batch override failed.", true);
          }
        } catch (err) {
          if (typeof onNotify === "function") onNotify(`Batch override error: ${err.message}`, true);
        } finally {
          if (typeof onMutateDone === "function") onMutateDone();
        }
      });
      tdActions.appendChild(btn);
    }
    return tdActions;
  }

  /** Builds the Sprint Drawer 6-column batch table with 8ch Model column and override buttons. */
  static buildPlanBatchesTable({ doc, ctrl, st, onMutateDone = null, onNotify = null } = {}) {
    const tbl = Object.assign(doc.createElement("table"), { className: "gx-tbl" });
    const thead = doc.createElement("thead");
    const hTr = doc.createElement("tr");
    for (const col of TABLE_COLUMNS) {
      const th = Object.assign(doc.createElement("th"), { textContent: col });
      if (col === "Model") th.className = MODEL_COL_CLASS;
      hTr.appendChild(th);
    }
    thead.appendChild(hTr);
    tbl.appendChild(thead);

    const tbody = doc.createElement("tbody");
    const batches = Array.isArray(st?.plan?.batches) ? st.plan.batches : [];
    const hasLeadingZero = Boolean(batches[0] && (batches[0].id === "0" || batches[0].synthetic));
    batches.forEach((b, idx) => {
      const isSyntheticZero = Boolean(b.synthetic || b.id === "0");
      const rowState = SprintBatchTableView.resolveBatchRowVisualState(ctrl, st.plan.sprint_id, b.id, idx);
      const tr = doc.createElement("tr");
      if (isSyntheticZero) tr.setAttribute?.("data-batch-zero", "1");
      if (rowState === "ACTIVE") tr.className = ROW_CLASS_ACTIVE;
      else if (rowState === "DONE") tr.className = ROW_CLASS_DONE;

      const tdIdx = Object.assign(doc.createElement("td"), { textContent: isSyntheticZero ? "0" : String(hasLeadingZero ? idx : idx + 1) });
      const tdTitle = Object.assign(doc.createElement("td"), { textContent: `${b.id}: ${b.title}` });
      const routing = SprintBatchTableView.resolveBatchRowRouting(ctrl, st, b, rowState);
      const tdModel = Object.assign(doc.createElement("td"), {
        className: MODEL_COL_CLASS,
        textContent: SprintBatchTableView.formatModelLabel(routing),
        title: SprintBatchTableView._formatModelTooltip(routing),
      });
      tdModel.setAttribute?.("data-batch-model", b.id);

      const tdFiles = doc.createElement("td");
      if (isSyntheticZero) {
        tdFiles.textContent = "—";
      } else {
        tdFiles.title = (b.expected_files || []).join("\n");
        tdFiles.textContent = String((b.expected_files || []).length);
      }
      const tdState = Object.assign(doc.createElement("td"), {
        textContent: SprintBatchTableView._formatRowStateLabel(rowState),
      });
      const tdActions = isSyntheticZero
        ? Object.assign(doc.createElement("td"), { textContent: "—" })
        : SprintBatchTableView._buildActionButtonsCell(doc, ctrl, b, onMutateDone, onNotify);

      for (const cell of [tdIdx, tdTitle, tdModel, tdFiles, tdState, tdActions]) tr.appendChild(cell);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    return tbl;
  }
}
