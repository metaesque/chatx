/**
 * Samples JS heap memory, emits tab telemetry heartbeats, and formats #gxDot tooltips.
 */

const MIB = 1024 * 1024;
const WINDOWS = ["1m", "10m", "60m"];

/** Collects per-tab telemetry, emits heartbeats, and renders #gxDot hover tooltips. */
export class TabTelemetryReporter {
  static HEARTBEAT_MSG_TYPE = "GEMX_TAB_TELEMETRY_HEARTBEAT";
  static MAX_TITLE_CHARS = 120;

  /** Samples Chrome performance.memory JS heap metrics or returns null when unsupported. */
  static sampleJsHeap(perfApi = globalThis.performance) {
    const mem = perfApi && typeof perfApi === "object" ? perfApi.memory : null;
    if (!mem || typeof mem !== "object") return null;
    const used = Number(mem.usedJSHeapSize);
    const total = Number(mem.totalJSHeapSize);
    const limit = Number(mem.jsHeapSizeLimit);
    if (!Number.isFinite(used) || used < 0) return null;
    const out = {
      usedBytes: Math.round(used),
      usedMb: Math.round((used / MIB) * 100) / 100,
    };
    if (Number.isFinite(total) && total >= 0) {
      out.totalBytes = Math.round(total);
      out.totalMb = Math.round((total / MIB) * 100) / 100;
    }
    if (Number.isFinite(limit) && limit > 0) {
      out.limitBytes = Math.round(limit);
      out.limitMb = Math.round((limit / MIB) * 100) / 100;
    }
    return out;
  }

  /** Collapses whitespace and clamps a single-line metadata string. */
  static cleanText(raw, maxLen = TabTelemetryReporter.MAX_TITLE_CHARS) {
    return String(raw || "").replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  /** Collects live tab title, sprint state, turn count, KV tokens, and JS heap snapshot. */
  static collectSnapshot(hud = null, opts = {}) {
    const doc = opts.doc || hud?.doc || globalThis.document || null;
    const win = opts.win || hud?.win || globalThis.window || null;
    const perfApi = opts.perfApi !== undefined ? opts.perfApi : win?.performance || globalThis.performance;
    const sprintState = opts.sprintState || hud?.sprintController?.state || null;
    const plan = sprintState?.plan || null;
    const curBatch =
      typeof hud?.sprintController?.getCurrentBatch === "function"
        ? hud.sprintController.getCurrentBatch()
        : null;
    const ledger = opts.ledger || hud?.lastLedger || null;
    const rawTitle = opts.title !== undefined ? opts.title : doc?.title || "";
    const url = opts.url !== undefined ? opts.url : win?.location?.href || "";
    const chatScope =
      opts.chatScope !== undefined ? opts.chatScope : win?.location?.pathname || "/app";
    const sprintId = String(
      opts.sprintId || sprintState?.sprintId || plan?.sprint_id || plan?.sprintId || ""
    ).trim();
    const sprintStatus = String(opts.sprintStatus || sprintState?.status || "").trim();
    const batchId = String(
      opts.batchId || curBatch?.id || sprintState?.activeBatchId || ""
    ).trim();
    const pageState = String(opts.pageState || hud?.lastPageState || "").trim();
    const rawTurns = opts.turnCount ?? ledger?.turnCount ?? hud?.lastTurns?.length ?? null;
    const turnCount =
      Number.isFinite(Number(rawTurns)) && Number(rawTurns) >= 0 ? Math.floor(Number(rawTurns)) : null;
    const rawKv = opts.kvTokens ?? ledger?.retainedTokens ?? null;
    const kvTokens =
      Number.isFinite(Number(rawKv)) && Number(rawKv) >= 0 ? Math.round(Number(rawKv)) : null;
    const jsHeap = opts.jsHeap !== undefined ? opts.jsHeap : TabTelemetryReporter.sampleJsHeap(perfApi);
    return {
      title: TabTelemetryReporter.cleanText(rawTitle),
      url: TabTelemetryReporter.cleanText(url, 300),
      chatScope: TabTelemetryReporter.cleanText(chatScope, 180) || "/app",
      sprintId,
      sprintStatus,
      batchId,
      pageState,
      turnCount,
      kvTokens,
      jsHeap,
    };
  }

  /** Builds flat query parameter extras for GET /status heartbeat enrichment. */
  static buildStatusQueryExtras(hud = null, opts = {}) {
    const snap = opts.snapshot || TabTelemetryReporter.collectSnapshot(hud, opts);
    const out = {};
    if (snap.title) out.title = snap.title;
    if (snap.sprintId) out.sprint_id = snap.sprintId;
    if (snap.sprintStatus) out.sprint_status = snap.sprintStatus;
    if (snap.batchId) out.batch_id = snap.batchId;
    if (snap.pageState) out.page_state = snap.pageState;
    if (snap.turnCount !== null) out.turn_count = String(snap.turnCount);
    if (snap.kvTokens !== null) out.kv_tokens = String(snap.kvTokens);
    if (snap.jsHeap) {
      out.heap_used_bytes = String(snap.jsHeap.usedBytes);
      out.heap_mb = String(snap.jsHeap.usedMb);
      if (snap.jsHeap.totalBytes !== undefined) out.heap_total_bytes = String(snap.jsHeap.totalBytes);
      if (snap.jsHeap.limitBytes !== undefined) out.heap_limit_bytes = String(snap.jsHeap.limitBytes);
      if (snap.jsHeap.limitMb !== undefined) out.heap_limit_mb = String(snap.jsHeap.limitMb);
    }
    return out;
  }

  /** Emits a GEMX_TAB_TELEMETRY_HEARTBEAT message to the MV3 service worker safely. */
  static emitHeartbeat(hud = null, opts = {}) {
    const snap = opts.snapshot || TabTelemetryReporter.collectSnapshot(hud, opts);
    const hasChromeSend =
      Boolean(globalThis.chrome?.runtime?.id) &&
      typeof globalThis.chrome?.runtime?.sendMessage === "function";
    const messenger =
      typeof opts.runtimeMessenger === "function"
        ? opts.runtimeMessenger
        : typeof hud?.telemetryMessenger === "function"
          ? hud.telemetryMessenger
          : hasChromeSend
            ? (p) => globalThis.chrome.runtime.sendMessage(p)
            : null;
    if (!messenger) return { ok: false, skipped: true, snapshot: snap };
    const payload = {
      type: TabTelemetryReporter.HEARTBEAT_MSG_TYPE,
      telemetry: {
        title: snap.title,
        url: snap.url,
        chat_scope: snap.chatScope,
        sprint_id: snap.sprintId,
        sprint_status: snap.sprintStatus,
        batch_id: snap.batchId,
        page_state: snap.pageState,
        turn_count: snap.turnCount,
        kv_tokens: snap.kvTokens,
        js_heap: snap.jsHeap
          ? {
              usedJSHeapSize: snap.jsHeap.usedBytes,
              totalJSHeapSize: snap.jsHeap.totalBytes ?? null,
              jsHeapSizeLimit: snap.jsHeap.limitBytes ?? null,
              used_mb: snap.jsHeap.usedMb,
              limit_mb: snap.jsHeap.limitMb ?? null,
            }
          : null,
        js_heap_used_mb: snap.jsHeap ? snap.jsHeap.usedMb : null,
        js_heap_limit_mb: snap.jsHeap?.limitMb ?? null,
      },
    };
    try {
      Promise.resolve(messenger(payload)).catch(() => {});
      return { ok: true, snapshot: snap, payload };
    } catch (_) {
      return { ok: false, snapshot: snap };
    }
  }

  /** Formats a single rolling window line separating commands from /status polls. */
  static formatWindowLine(label, winObj) {
    const cmd = winObj?.commands || {};
    const poll = winObj?.polls || {};
    const cCnt = Number(cmd.count || 0);
    const pCnt = Number(poll.count || 0);
    const cWall = Number(cmd.avg_wall_ms || 0).toFixed(1);
    const cCpu = Number(cmd.avg_cpu_ms || 0).toFixed(1);
    const pWall = Number(poll.avg_wall_ms || 0).toFixed(1);
    return `${label}: cmd=${cCnt} (${cWall}ms wall, ${cCpu}ms cpu) | poll=${pCnt} (${pWall}ms)`;
  }

  /** Formats a multi-line #gxDot hover tooltip combining bridge status and tab telemetry. */
  static formatDotTooltip(opts = {}) {
    const baseTitle = String(opts.baseTitle || "ChelaX bridge (127.0.0.1:8766)").trim();
    const statusData = opts.statusData || null;
    const telem = opts.tabTelemetry || statusData?.tab_telemetry || null;
    const localSnap = opts.snapshot || (opts.hud ? TabTelemetryReporter.collectSnapshot(opts.hud, opts) : null);
    const tabRow = telem?.tab || null;
    const lines = [baseTitle];

    const title = tabRow?.title || localSnap?.title || "";
    if (title) lines.push(`Tab: ${title}`);

    const sprintId = tabRow?.sprint_id || localSnap?.sprintId || "";
    const sprintStatus = tabRow?.sprint_status || localSnap?.sprintStatus || "";
    const batchId = tabRow?.batch_id || localSnap?.batchId || "";
    if (sprintId) {
      const parts = [sprintId];
      if (sprintStatus) parts.push(sprintStatus);
      if (batchId) parts.push(batchId);
      lines.push(`Sprint: ${parts.join(" | ")}`);
    }

    const usedMb = tabRow?.js_heap_used_mb ?? localSnap?.jsHeap?.usedMb ?? null;
    const limitMb = tabRow?.js_heap_limit_mb ?? localSnap?.jsHeap?.limitMb ?? null;
    if (typeof usedMb === "number" && Number.isFinite(usedMb)) {
      const limSuffix =
        typeof limitMb === "number" && Number.isFinite(limitMb)
          ? ` / ${Math.round(limitMb)} MB`
          : "";
      lines.push(`JS Heap: ${usedMb.toFixed(1)} MB${limSuffix}`);
    }

    if (telem && Number.isFinite(Number(telem.tab_count))) {
      const staleCnt = Number(telem.stale_tab_count || 0);
      const stalePart = staleCnt > 0 ? `, ${staleCnt} stale` : "";
      lines.push(`Live Tabs: ${Number(telem.tab_count)}${stalePart}`);
    }

    const windows = tabRow?.windows || telem?.server_totals || null;
    if (windows && typeof windows === "object") {
      for (const wKey of WINDOWS) {
        if (windows[wKey]) {
          lines.push(TabTelemetryReporter.formatWindowLine(wKey, windows[wKey]));
        }
      }
    }
    return lines.join("\n");
  }

  /** Formats and assigns the hover tooltip onto #gxDot and returns the tooltip text. */
  static applyDotTooltip(dotEl, opts = {}) {
    const tooltip = TabTelemetryReporter.formatDotTooltip(opts);
    if (dotEl && typeof dotEl === "object") {
      dotEl.title = tooltip;
    }
    return tooltip;
  }
}
