/** Tracks per-chat pending quarantine state and renders 4-bucket HUD receipts. */

import { QuarantineRepairController } from "./QuarantineRepairController.js";
import { SelectionGuard } from "./SelectionGuard.js";

const STRUCTURED_ORDER = ["MEM", "TODO", "REM", "ADD", "SPRINT_UPDATE", "RFQ"];
const CHANNEL_COLORS = {
  FILE: "#38bdf8",
  PATCH: "#818cf8",
  APPEND: "#a78bfa",
  OVERLAY_PROMOTE: "#34d399",
  MEM: "#fbbf24",
  TODO: "#fb923c",
  REM: "#fb923c",
  ADD: "#fb923c",
  SPRINT_UPDATE: "#c084fc",
  RFQ: "#f472b6",
  NOOP: "#94a3b8",
};

/** Manages chat-scoped pending quarantine state and inline Mode B receipt drawers. */
export class IngestReceiptDrawer {
  /** Initializes per-scope pending quarantine and cleared-ID maps. */
  constructor(opts = {}) {
    this._pendingByScope = new Map();
    this._clearedIdsByScope = new Map();
    this._defaultScopeFn = typeof opts.getScope === "function" ? opts.getScope : null;
  }

  /** Lazily returns or attaches an IngestReceiptDrawer singleton onto hud. */
  static getOrCreate(hud) {
    if (!hud || typeof hud !== "object") return new IngestReceiptDrawer();
    if (!(hud._receiptDrawer instanceof IngestReceiptDrawer)) {
      hud._receiptDrawer = new IngestReceiptDrawer({
        getScope: () => hud._getActivePathScope?.() || hud.win?.location?.pathname || "/app",
      });
    }
    return hud._receiptDrawer;
  }

  _resolveScope(scopeKey = "") {
    const raw = String(scopeKey || (this._defaultScopeFn ? this._defaultScopeFn() : "") || "/app").trim();
    return raw.replace(/\/+$/, "") || "/app";
  }

  _isClearedId(scopeKey, quarantineId) {
    const qid = String(quarantineId || "").trim();
    if (!qid) return false;
    const set = this._clearedIdsByScope.get(scopeKey);
    return Boolean(set && set.has(qid));
  }

  /** Normalizes a raw pending quarantine object into canonical HUD state or null. */
  static normalizePendingQuarantine(raw = null, fallbackScope = "") {
    if (!raw || typeof raw !== "object") return null;
    const status = String(raw.status || "pending").trim().toLowerCase();
    if (status === "promoted" || status === "superseded") return null;
    const qInfo = raw.quarantine && typeof raw.quarantine === "object" ? raw.quarantine : raw;
    const qErrors = Array.isArray(raw.errors) ? raw.errors : Array.isArray(qInfo.errors) ? qInfo.errors : [];
    const binding = QuarantineRepairController.extractQuarantineBinding(raw, qInfo, qErrors);
    if (!binding.quarantineId && binding.stagedFiles.length === 0) return null;
    return {
      quarantineId: binding.quarantineId,
      quarantine_id: binding.quarantineId,
      status: "pending",
      stagedFiles: binding.stagedFiles,
      staged_files: binding.stagedFiles,
      stagedCount: binding.stagedFiles.length,
      turnIndex: Number(qInfo.turn_index ?? raw.turn_index ?? raw.turnIndex ?? 0) || 0,
      filesDir: binding.filesDir,
      files_dir: binding.filesDir,
      errorsPath: binding.errorsPath,
      errors_path: binding.errorsPath,
      scope: String(raw.scope || fallbackScope || "").trim(),
      warning: String(raw.pending_quarantine_warning || raw.warning || "").trim(),
    };
  }

  /** Extracts pending quarantine metadata from recent self-heal prompt markers. */
  static extractPendingFromTurns(turns = [], scopeKey = "") {
    if (!Array.isArray(turns) || turns.length === 0) return null;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const prompt = String(turns[i]?.promptText || "");
      if (!prompt || (!/QUARANTINE_ID\s*:/i.test(prompt) && !/SELF-HEAL OVERLAY INSTRUCTIONS/i.test(prompt))) {
        continue;
      }
      const qid = QuarantineRepairController.extractQuarantineId(prompt);
      const stagedFiles = [];
      const markerIdx = prompt.indexOf("ALREADY-STAGED CLEAN QUARANTINE FILES");
      if (markerIdx !== -1) {
        const tailLines = prompt.slice(markerIdx).split("\n").slice(1);
        for (const ln of tailLines) {
          const t = ln.trim();
          if (!t) continue;
          if (t.startsWith("#")) break;
          const m = t.match(/^-\s+(\S.+)$/);
          if (m) stagedFiles.push(m[1].trim());
        }
      }
      const norm = IngestReceiptDrawer.normalizePendingQuarantine(
        {
          quarantine_id: qid,
          staged_files: stagedFiles,
          status: "pending",
          turn_index: Number(turns[i]?.turnNumber) || i + 1,
        },
        scopeKey
      );
      if (norm) return norm;
    }
    return null;
  }

  /** Synchronizes active pending quarantine state from a GET /status payload. */
  syncFromStatus(statusData = null, scopeKey = "") {
    const scope = this._resolveScope(scopeKey);
    if (!statusData || typeof statusData !== "object") return this._pendingByScope.get(scope) || null;
    const rawPending = statusData.pending_quarantine;
    if (rawPending && typeof rawPending === "object") {
      const norm = IngestReceiptDrawer.normalizePendingQuarantine(rawPending, scope);
      if (norm && !this._isClearedId(scope, norm.quarantineId)) {
        this._pendingByScope.set(scope, norm);
        return norm;
      }
    }
    if ("pending_quarantine" in statusData && !rawPending) {
      this._pendingByScope.delete(scope);
      return null;
    }
    if (statusData.has_quarantine === false) {
      this._pendingByScope.delete(scope);
      return null;
    }
    return this._pendingByScope.get(scope) || null;
  }

  /** Records an active pending quarantine batch from a 400/422 bridge response. */
  recordQuarantineFailure(respData = null, scopeKey = "", meta = {}) {
    const scope = this._resolveScope(scopeKey);
    if (!respData || typeof respData !== "object") return null;
    const merged = {
      ...respData,
      turn_index: respData.turn_index ?? respData.quarantine?.turn_index ?? meta.turnNumber ?? 0,
    };
    const norm = IngestReceiptDrawer.normalizePendingQuarantine(merged, scope);
    if (!norm) return null;
    if (norm.quarantineId) {
      const cleared = this._clearedIdsByScope.get(scope);
      if (cleared) cleared.delete(norm.quarantineId);
    }
    this._pendingByScope.set(scope, norm);
    return norm;
  }

  /** Updates or clears pending quarantine state after a 200 POST /ingest response. */
  recordIngestOutcome(respData = null, scopeKey = "") {
    const scope = this._resolveScope(scopeKey);
    if (!respData || typeof respData !== "object") return null;
    const promoted = Boolean(respData.promoted_from_quarantine);
    const qid = QuarantineRepairController.extractQuarantineId(respData, respData.quarantine);
    if (promoted) {
      this.clearPendingQuarantine(scope, qid);
      return null;
    }
    if (respData.pending_quarantine) {
      const norm = IngestReceiptDrawer.normalizePendingQuarantine(
        {
          ...respData.pending_quarantine,
          pending_quarantine_warning: respData.pending_quarantine_warning || "",
        },
        scope
      );
      if (norm) {
        this._pendingByScope.set(scope, norm);
        return norm;
      }
    }
    return this._pendingByScope.get(scope) || null;
  }

  /** Returns active pending quarantine metadata for scopeKey or prompt markers. */
  getPendingQuarantine(scopeKey = "", turns = null) {
    const scope = this._resolveScope(scopeKey);
    const stored = this._pendingByScope.get(scope) || null;
    if (stored && !this._isClearedId(scope, stored.quarantineId)) return stored;
    const fromTurns = IngestReceiptDrawer.extractPendingFromTurns(turns || [], scope);
    if (fromTurns && !this._isClearedId(scope, fromTurns.quarantineId)) return fromTurns;
    return null;
  }

  /** Clears active pending quarantine state and tombstones promoted quarantineId. */
  clearPendingQuarantine(scopeKey = "", quarantineId = "") {
    const scope = this._resolveScope(scopeKey);
    const prev = this._pendingByScope.get(scope);
    const effId = String(quarantineId || prev?.quarantineId || "").trim();
    if (effId) {
      let cleared = this._clearedIdsByScope.get(scope);
      if (!cleared) {
        cleared = new Set();
        this._clearedIdsByScope.set(scope, cleared);
      }
      cleared.add(effId);
    }
    this._pendingByScope.delete(scope);
  }

  /** Normalizes a bridge ingest payload into the 4 disjoint receipt buckets. */
  static normalizeReceiptPayload(data = null) {
    const d = data && typeof data === "object" ? data : {};
    const hasExplicitBuckets =
      Array.isArray(d.direct_files_written) ||
      Array.isArray(d.quarantine_files_promoted) ||
      Array.isArray(d.noop_identical_files) ||
      (d.structured_records_applied && typeof d.structured_records_applied === "object");

    const writtenAll = Array.isArray(d.written_files) ? d.written_files.filter(Boolean) : [];
    const promotedFiles = Array.isArray(d.quarantine_files_promoted)
      ? d.quarantine_files_promoted.filter(Boolean)
      : d.promoted_from_quarantine && !hasExplicitBuckets
      ? writtenAll
      : [];
    const directFiles = Array.isArray(d.direct_files_written)
      ? d.direct_files_written.filter(Boolean)
      : hasExplicitBuckets
      ? []
      : d.promoted_from_quarantine
      ? []
      : writtenAll;
    const noopFiles = Array.isArray(d.noop_identical_files)
      ? d.noop_identical_files.filter(Boolean)
      : [];

    const structCounts = {};
    let structTotal = 0;
    let ledgerPaths = [];
    if (d.structured_records_applied && typeof d.structured_records_applied === "object") {
      const rawCounts = d.structured_records_applied.counts || {};
      for (const [k, v] of Object.entries(rawCounts)) {
        const n = Math.max(0, Math.trunc(Number(v) || 0));
        if (n > 0) structCounts[k.toUpperCase()] = n;
      }
      structTotal = Math.max(
        0,
        Math.trunc(Number(d.structured_records_applied.total) || 0),
        Object.values(structCounts).reduce((acc, v) => acc + v, 0)
      );
      ledgerPaths = Array.isArray(d.structured_records_applied.ledger_paths)
        ? d.structured_records_applied.ledger_paths.filter(Boolean)
        : [];
    } else if (d.counts && typeof d.counts === "object") {
      for (const ch of STRUCTURED_ORDER) {
        const n = Math.max(0, Math.trunc(Number(d.counts[ch] ?? (ch === "RFQ" ? d.counts.JSON : 0)) || 0));
        if (n > 0) {
          structCounts[ch] = n;
          structTotal += n;
        }
      }
    }

    const computedTotal = directFiles.length + promotedFiles.length + structTotal;
    const totalMutations =
      Number.isFinite(Number(d.total_mutations)) && hasExplicitBuckets
        ? Math.max(0, Math.trunc(Number(d.total_mutations)))
        : computedTotal;

    const rawOps = Array.isArray(d.op_receipts) ? d.op_receipts : [];
    const opReceipts = rawOps
      .filter((item) => item && typeof item === "object")
      .map((item) => ({
        op: String(item.op || "FILE").toUpperCase(),
        relPath: String(item.rel_path || item.relPath || "").trim(),
        preSha8: String(item.pre_sha8 || item.preSha8 || "none").trim(),
        postSha8: String(item.post_sha8 || item.postSha8 || "none").trim(),
        lineDelta: Math.trunc(Number(item.line_delta ?? item.lineDelta ?? 0) || 0),
        bucket: String(item.bucket || "direct").trim(),
        count: Number(item.count || 0) || 0,
      }));

    return {
      directFiles,
      promotedFiles,
      sourceQuarantineId: String(d.source_quarantine_id || d.quarantine_id || "").trim(),
      structured: { total: structTotal, counts: structCounts, ledgerPaths },
      noopFiles,
      totalMutations,
      opReceipts,
    };
  }

  /** Formats 4-bucket receipt summary, reserving (0 changes) strictly for no-ops. */
  static formatReceiptSummary(data = null, actionPrefix = "Applied") {
    const prefix = String(actionPrefix || "Applied").trim();
    const rec = IngestReceiptDrawer.normalizeReceiptPayload(data);
    if (rec.totalMutations === 0) {
      return `${prefix} (0 changes)`;
    }
    const parts = [];
    if (rec.directFiles.length > 0) {
      const n = rec.directFiles.length;
      parts.push(`${n} ${n === 1 ? "file" : "files"}`);
    }
    if (rec.promotedFiles.length > 0) {
      parts.push(`${rec.promotedFiles.length} promoted from quarantine`);
    }
    const seenStruct = new Set();
    for (const ch of STRUCTURED_ORDER) {
      const n = rec.structured.counts[ch] || 0;
      if (n > 0) {
        parts.push(`${n} ${ch}`);
        seenStruct.add(ch);
      }
    }
    for (const [ch, n] of Object.entries(rec.structured.counts)) {
      if (!seenStruct.has(ch) && n > 0) parts.push(`${n} ${ch}`);
    }
    const unit = rec.totalMutations === 1 ? "change" : "changes";
    const detail = parts.length > 0 ? `: ${parts.join(" + ")}` : "";
    return `${prefix} ${rec.totalMutations} ${unit}${detail}`;
  }

  /** Builds the complete Mode B success badge string with 4-bucket summary. */
  static buildSuccessBadge(data = null, actionPrefix = "Applied", timingsSummary = "") {
    const summary = IngestReceiptDrawer.formatReceiptSummary(data, actionPrefix);
    const tRes = data?.test_result;
    let testPart = "";
    if (tRes?.ran) {
      const projs = Array.isArray(tRes.projects) && tRes.projects.length > 0 ? tRes.projects.join(",") : "workspace";
      testPart = tRes.ok ? ` · Tests PASS (${projs})` : ` · Tests FAILED (${projs})`;
    }
    const timingPart = timingsSummary ? ` · ${timingsSummary}` : "";
    const icon = tRes?.ran && !tRes.ok ? "❌" : "✅";
    return `${icon} ${summary}${testPart}${timingPart}`;
  }

  static _formatLineDelta(delta) {
    const n = Math.trunc(Number(delta) || 0);
    if (n > 0) return `+${n}L`;
    if (n < 0) return `${n}L`;
    return "0L";
  }

  /** Renders or updates the expandable inline 4-bucket receipt drawer under bottomBar. */
  static renderReceiptDrawer(hud, block, bottomBar, barScope) {
    const doc = hud?.doc;
    if (!doc || typeof doc.createElement !== "function" || !barScope) return null;
    const st = hud.blockStates?.get?.(block.blockId) || {};
    let drawer =
      typeof barScope.querySelector === "function"
        ? barScope.querySelector(`[data-gemx-receipt-drawer="${block.blockId}"]`)
        : null;
    const receiptSource = st.receiptData || st.lastIngestData || null;
    const rec = receiptSource ? IngestReceiptDrawer.normalizeReceiptPayload(receiptSource) : null;
    if (!rec || rec.opReceipts.length === 0) {
      if (drawer) drawer.remove();
      return null;
    }
    if (drawer && SelectionGuard.hasSelectionIn([drawer, bottomBar], doc, hud.shadow || null, hud.win || null)) {
      hud._selectionFreezePending = true;
      hud._ensureSelectionClearListener?.();
      return drawer;
    }

    const expanded = Boolean(st.receiptExpanded);
    const summaryText = IngestReceiptDrawer.formatReceiptSummary(receiptSource, st.receiptPrefix || "Applied");
    const opSig = rec.opReceipts.map((r) => `${r.op}:${r.relPath}:${r.postSha8}:${r.lineDelta}`).join("|");
    const renderSig = `${expanded ? "1" : "0"}#${summaryText}#${opSig}`;
    if (drawer && drawer.getAttribute("data-render-sig") === renderSig) return drawer;

    if (!drawer) {
      drawer = doc.createElement("div");
      drawer.setAttribute("data-gemx-injected", "1");
      drawer.setAttribute("data-gemx-receipt-drawer", block.blockId);
      drawer.style.cssText =
        "display:flex;flex-direction:column;gap:4px;padding:6px 10px;margin:0 0 8px 0;" +
        "border-radius:7px;background:rgba(15,23,42,0.82);border:1px solid rgba(56,189,248,0.32);" +
        "color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;font-size:11px;user-select:text;";
      if (typeof hud._insertAfterNode === "function") {
        hud._insertAfterNode(bottomBar?.parentNode || barScope, bottomBar, drawer);
      } else {
        (bottomBar?.parentNode || barScope).appendChild?.(drawer);
      }
    }

    drawer.setAttribute("data-render-sig", renderSig);
    drawer.innerHTML = "";

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.setAttribute("data-gemx-receipt-toggle", block.blockId);
    toggleBtn.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;width:100%;background:transparent;" +
      "border:none;color:#bae6fd;font-size:11px;font-weight:600;padding:0;cursor:pointer;text-align:left;";
    const arrow = expanded ? "▾" : "▸";
    const qSuffix = rec.sourceQuarantineId ? ` · batch ${rec.sourceQuarantineId}` : "";
    toggleBtn.textContent = `${arrow} Receipt: ${summaryText} (${rec.opReceipts.length} artifact${rec.opReceipts.length === 1 ? "" : "s"}${qSuffix})`;
    toggleBtn.addEventListener("click", () => {
      const cur = hud.blockStates?.get?.(block.blockId) || {};
      hud.blockStates?.set?.(block.blockId, { ...cur, receiptExpanded: !cur.receiptExpanded });
      IngestReceiptDrawer.renderReceiptDrawer(hud, block, bottomBar, barScope);
    });
    drawer.appendChild(toggleBtn);

    const listEl = doc.createElement("div");
    listEl.setAttribute("data-gemx-receipt-list", block.blockId);
    listEl.style.cssText = expanded
      ? "display:flex;flex-direction:column;gap:3px;padding-top:4px;border-top:1px solid rgba(148,163,184,0.2);"
      : "display:none;";

    for (const item of rec.opReceipts) {
      const row = doc.createElement("div");
      row.setAttribute("data-gemx-receipt-row", item.relPath || item.op);
      row.style.cssText =
        "display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;";
      const tag = doc.createElement("span");
      const fg = CHANNEL_COLORS[item.op] || "#cbd5e1";
      tag.style.cssText = `color:${fg};font-weight:700;min-width:64px;`;
      tag.textContent = `[${item.op}]`;
      const pathSpan = doc.createElement("span");
      pathSpan.style.cssText = "color:#f8fafc;flex:1 1 auto;word-break:break-all;";
      pathSpan.textContent = item.relPath || "(ledger)";
      const deltaSpan = doc.createElement("span");
      deltaSpan.style.cssText =
        item.lineDelta > 0 ? "color:#4ade80;" : item.lineDelta < 0 ? "color:#f87171;" : "color:#94a3b8;";
      deltaSpan.textContent = IngestReceiptDrawer._formatLineDelta(item.lineDelta);
      const shaSpan = doc.createElement("span");
      shaSpan.style.cssText = "color:#94a3b8;";
      shaSpan.textContent = `sha:${item.postSha8}`;
      row.appendChild(tag);
      row.appendChild(pathSpan);
      row.appendChild(deltaSpan);
      row.appendChild(shaSpan);
      listEl.appendChild(row);
    }
    drawer.appendChild(listEl);
    return drawer;
  }
}
