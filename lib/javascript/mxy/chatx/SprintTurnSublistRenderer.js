/** Renders Batch-0 discovery rows and nested per-turn status sub-rows in the Sprint Queue drawer. */

/** Enhances SprintHudRenderer tables with Batch 0 and per-turn activity sub-lists under ACTIVE rows. */
export class SprintTurnSublistRenderer {
  static MAX_EVENTS_PER_BATCH = 16;

  /** Initializes document reference for DOM row creation. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
  }

  /** Returns Shadow-DOM styles highlighting ACTIVE batches and formatting nested per-turn sub-rows. */
  static getStyles() {
    return `
      .gx-tbl tr.gx-batch-active td {
        background: rgba(37, 99, 235, 0.22);
        color: #eff6ff;
        font-weight: 600;
      }
      .gx-tbl tr.gx-batch-active td:first-child {
        border-left: 3px solid #60a5fa;
      }
      .gx-tbl tr.gx-batch-subrow td {
        background: rgba(15, 23, 42, 0.78);
        padding: 5px 10px 7px 20px;
        border-bottom: 1px solid rgba(96, 165, 250, 0.28);
      }
      .gx-turn-sublist {
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: 10.5px;
        color: #cbd5e1;
      }
      .gx-turn-subitem {
        display: flex;
        align-items: center;
        gap: 6px;
        line-height: 1.3;
      }
      .gx-turn-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        flex-shrink: 0;
        background: #60a5fa;
      }
      .gx-turn-dot.ok { background: #22c55e; }
      .gx-turn-dot.warn { background: #f59e0b; }
      .gx-turn-dot.err { background: #ef4444; }
    `;
  }

  /** Appends a deduplicated per-turn activity entry onto sprintController.state.batchTurnLogs. */
  static recordTurnEvent(state, { batchId = "0", turnNumber = 0, text = "", tone = "info" } = {}) {
    if (!state || typeof state !== "object") return [];
    const cleanText = String(text || "").trim();
    if (!cleanText) return [];
    const key = String(batchId || "0");
    if (!state.batchTurnLogs || typeof state.batchTurnLogs !== "object") {
      state.batchTurnLogs = {};
    }
    const list = Array.isArray(state.batchTurnLogs[key]) ? state.batchTurnLogs[key] : [];
    const turnLbl = Number(turnNumber) > 0 ? `T#${turnNumber}` : "Init";
    const last = list.length > 0 ? list[list.length - 1] : null;
    if (last && last.text === cleanText && last.turnLbl === turnLbl) {
      return list;
    }
    list.push({ turnLbl, text: cleanText, tone });
    if (list.length > SprintTurnSublistRenderer.MAX_EVENTS_PER_BATCH) {
      list.splice(0, list.length - SprintTurnSublistRenderer.MAX_EVENTS_PER_BATCH);
    }
    state.batchTurnLogs[key] = list;
    return list;
  }

  /** Collects recorded per-turn entries plus live fallback progress for a batch row. */
  static buildActiveBatchEvents(state, batchObj, turnCount = 0) {
    if (!state || typeof state !== "object") return [];
    const batchId = (batchObj && batchObj.id) || "0";
    const logs =
      state.batchTurnLogs && Array.isArray(state.batchTurnLogs[batchId])
        ? state.batchTurnLogs[batchId].slice()
        : [];
    const subEvents = Array.isArray(batchObj?.subEvents) ? batchObj.subEvents : [];
    for (const ev of subEvents) {
      if (ev && ev.summary) {
        logs.push({
          turnLbl: Number(ev.turnNumber) > 0 ? `T#${ev.turnNumber}` : `R${ev.round || 1}`,
          text: String(ev.summary),
          tone: ev.status === "DONE" ? "ok" : "info",
        });
      }
    }
    if (logs.length === 0 && state.statusDetail) {
      const isErr = String(state.status || "").startsWith("PAUSED") || String(state.status || "").startsWith("HALTED");
      logs.push({
        turnLbl: turnCount > 0 ? `T#${turnCount}` : "Live",
        text: String(state.statusDetail),
        tone: isErr ? "warn" : "info",
      });
    }
    if (logs.length === 0 && batchId === "0") {
      logs.push({
        turnLbl: turnCount > 0 ? `T#${turnCount}` : "Init",
        text: "Awaiting Turn-0 discovery & [SPRINT] manifest",
        tone: "info",
      });
    }
    if (batchObj && Array.isArray(batchObj.expected_files) && batchObj.expected_files.length > 0) {
      const verifiedCnt = Array.isArray(state.verifiedBatchFiles) ? state.verifiedBatchFiles.length : 0;
      logs.push({
        turnLbl: "Files",
        text: `Verified ${verifiedCnt}/${batchObj.expected_files.length} expected file(s) on disk`,
        tone: verifiedCnt >= batchObj.expected_files.length ? "ok" : "info",
      });
    }
    return logs;
  }

  /** Hooks state-change logging and wraps SprintHudRenderer.renderSprintDrawer idempotently. */
  installOnHud(hud) {
    if (!hud || !hud.sprintRenderer || hud.sprintRenderer._sublistWrapped) return false;
    if (hud.shadow && !hud.shadow.getElementById?.("gxSublistStyles") && this.doc?.createElement) {
      const styleEl = this.doc.createElement("style");
      styleEl.id = "gxSublistStyles";
      styleEl.textContent = SprintTurnSublistRenderer.getStyles();
      hud.shadow.appendChild?.(styleEl);
    }

    const ctrl = hud.sprintController;
    if (ctrl && !ctrl._sublistHooked) {
      ctrl._sublistHooked = true;
      ctrl.turnSublistLog = (msg, tone = "info") => {
        const bId = ctrl.getCurrentBatch?.()?.id || "0";
        SprintTurnSublistRenderer.recordTurnEvent(ctrl.state, {
          batchId: bId,
          turnNumber: Array.isArray(hud.turns) ? hud.turns.length : 0,
          text: msg,
          tone,
        });
      };
      const prevOnChange = ctrl.onStateChange;
      ctrl.onStateChange = (st) => {
        const bId = ctrl.getCurrentBatch?.()?.id || "0";
        if (st && st.statusDetail) {
          const isWarn = String(st.status || "").startsWith("PAUSED") || String(st.status || "").startsWith("HALTED");
          const isOk = st.status === "COMPLETED";
          SprintTurnSublistRenderer.recordTurnEvent(st, {
            batchId: bId,
            turnNumber: Array.isArray(hud.turns) ? hud.turns.length : 0,
            text: st.statusDetail,
            tone: isOk ? "ok" : isWarn ? "warn" : "info",
          });
        }
        if (typeof prevOnChange === "function") prevOnChange(st);
      };
    }

    const origRender = hud.sprintRenderer.renderSprintDrawer.bind(hud.sprintRenderer);
    hud.sprintRenderer.renderSprintDrawer = (titleEl, bodyEl, ledger) => {
      const res = origRender(titleEl, bodyEl, ledger);
      this.enhanceDrawerDom(bodyEl, hud.sprintController, Array.isArray(hud.turns) ? hud.turns.length : 0);
      return res;
    };
    hud.sprintRenderer._sublistWrapped = true;
    return true;
  }

  /** Injects Batch 0 and the indented per-turn sub-row beneath the ACTIVE batch row in drawerBodyEl. */
  enhanceDrawerDom(drawerBodyEl, ctrl, turnCount = 0) {
    if (!drawerBodyEl || !ctrl || !this.doc?.createElement) return false;
    const st = ctrl.state || {};
    const hasLockedPlan = Boolean(ctrl.hasPlan?.() && st.plan);

    if (!hasLockedPlan) {
      let tbl = drawerBodyEl.querySelector?.("table.gx-tbl") || null;
      if (!tbl) {
        const zeroBox = this.doc.createElement("div");
        zeroBox.className = "gx-sprint-box";
        zeroBox.setAttribute?.("data-gemx-batch0-box", "1");
        zeroBox.appendChild(this._createSeedBatchZeroTable(st, turnCount));
        if (drawerBodyEl.firstChild && typeof drawerBodyEl.insertBefore === "function") {
          drawerBodyEl.insertBefore(zeroBox, drawerBodyEl.firstChild);
        } else {
          drawerBodyEl.appendChild?.(zeroBox);
        }
      }
      return true;
    }

    const tbl = drawerBodyEl.querySelector?.("table.gx-tbl") || null;
    const tbody = tbl?.querySelector?.("tbody") || null;
    if (!tbody) return false;

    const firstBatch = st.plan.batches?.[0] || null;
    const firstHasZero = Boolean(firstBatch && (firstBatch.id === "0" || firstBatch.synthetic));
    const existingZero = tbody.querySelector?.('tr[data-batch-zero="1"]') || null;
    if (!firstHasZero && !existingZero) {
      const trZero = this._buildBatchZeroDoneRow();
      if (tbody.firstChild && typeof tbody.insertBefore === "function") {
        tbody.insertBefore(trZero, tbody.firstChild);
      } else {
        tbody.appendChild?.(trZero);
      }
    }

    const oldSubrow = tbody.querySelector?.("tr.gx-batch-subrow") || null;
    oldSubrow?.remove?.();

    const activeRow = tbody.querySelector?.("tr.gx-batch-active") || null;
    if (!activeRow) return true;
    const curBatch = ctrl.getCurrentBatch?.() || null;
    const events = SprintTurnSublistRenderer.buildActiveBatchEvents(st, curBatch, turnCount);
    if (events.length === 0) return true;

    const subTr = this._buildSublistRow(events);
    if (activeRow.nextSibling && typeof tbody.insertBefore === "function") {
      tbody.insertBefore(subTr, activeRow.nextSibling);
    } else {
      tbody.appendChild?.(subTr);
    }
    return true;
  }

  _createSeedBatchZeroTable(st, turnCount) {
    const tbl = this.doc.createElement("table");
    tbl.className = "gx-tbl";
    const thead = this.doc.createElement("thead");
    const hTr = this.doc.createElement("tr");
    for (const col of ["#", "Batch", "Gear", "Files", "State", "Actions"]) {
      const th = this.doc.createElement("th");
      th.textContent = col;
      hTr.appendChild(th);
    }
    thead.appendChild(hTr);
    tbl.appendChild(thead);

    const tbody = this.doc.createElement("tbody");
    const tr = this.doc.createElement("tr");
    tr.className = "gx-batch-active";
    tr.setAttribute?.("data-batch-zero", "1");
    const seedGear = st.seedManifest?.gear || "HIGH";
    for (const val of ["0", "0: Discovery & Sprint Plan", `[${seedGear}]`, "—", "▶ ACTIVE", "—"]) {
      const td = this.doc.createElement("td");
      td.textContent = val;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
    const events = SprintTurnSublistRenderer.buildActiveBatchEvents(st, { id: "0", expected_files: [] }, turnCount);
    if (events.length > 0) {
      tbody.appendChild(this._buildSublistRow(events));
    }
    tbl.appendChild(tbody);
    return tbl;
  }

  _buildBatchZeroDoneRow() {
    const tr = this.doc.createElement("tr");
    tr.className = "gx-batch-done";
    tr.setAttribute?.("data-batch-zero", "1");
    for (const val of ["0", "0: Discovery & Sprint Plan", "[HIGH]", "—", "✓ DONE", "—"]) {
      const td = this.doc.createElement("td");
      td.textContent = val;
      tr.appendChild(td);
    }
    return tr;
  }

  _buildSublistRow(events) {
    const tr = this.doc.createElement("tr");
    tr.className = "gx-batch-subrow";
    const td = this.doc.createElement("td");
    td.colSpan = 6;
    td.setAttribute?.("colspan", "6");
    const wrap = this.doc.createElement("div");
    wrap.className = "gx-turn-sublist";

    for (const ev of events) {
      const item = this.doc.createElement("div");
      item.className = "gx-turn-subitem";
      const dot = this.doc.createElement("span");
      dot.className = `gx-turn-dot ${ev.tone || "info"}`;
      const txt = this.doc.createElement("span");
      txt.textContent = `${ev.turnLbl} · ${ev.text}`;
      item.appendChild(dot);
      item.appendChild(txt);
      wrap.appendChild(item);
    }

    td.appendChild(wrap);
    tr.appendChild(td);
    return tr;
  }
}
