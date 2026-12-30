/**
 * Localhost HTTP companion client (127.0.0.1:8766) for sync_todos.py --serve.
 * Supports MV3 content-script relay and direct service-worker or Node fetch.
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

const BUNDLE_MANIFEST_ROW_RE =
  /^\s*-\s+(\S+)\s+\|\s+([\d,]+)\s+lines\s+\|\s+([\d,]+)\s+B\s+\|\s+sha256:([0-9a-f]{12})\s*$/gm;
const MAX_MANIFEST_HEADER_CHARS = 262144;

const DEFAULT_RETRY_DELAYS_MS = Object.freeze([350, 800, 1600]);
const RETRYABLE_ROUTES = new Set([
  "/status", "/ping", "/run-tests", "/test-output", "/batch-preflight",
  "/pack", "/read-files", "/reconcile-sprint", "/sprint-ledger",
]);
const NON_RETRYABLE_MSG_RE =
  /extension context invalidated|refresh this gemini tab|illegal invocation|fetch api unavailable/i;
const TRANSIENT_NET_ERR_RE =
  /failed to fetch|fetch failed|network\s*error|load failed|econnrefused|econnreset|econnaborted|epipe|ehostunreach|enetunreach|und_err|socket|unreachable|connection\s+(?:refused|reset|closed)/i;

function _normalizeBridgeRoute(route = "/") {
  let raw = String(route || "/").trim();
  if (/^https?:\/\//i.test(raw)) {
    try { raw = new URL(raw).pathname || "/"; } catch (_) {}
  }
  const qIdx = raw.indexOf("?");
  if (qIdx !== -1) raw = raw.slice(0, qIdx);
  const hIdx = raw.indexOf("#");
  if (hIdx !== -1) raw = raw.slice(0, hIdx);
  if (!raw.startsWith("/")) raw = "/" + raw;
  return raw.length > 1 ? raw.replace(/\/+$/, "") : "/";
}

function _isTransientBridgeError(errOrRes, timedOut = false) {
  if (timedOut || !errOrRes) return false;
  const msg = typeof errOrRes === "string"
    ? errOrRes
    : String(errOrRes.error || errOrRes.message || "");
  if (errOrRes.invalidated === true || NON_RETRYABLE_MSG_RE.test(msg)) return false;
  if (!/econnaborted/i.test(msg) && (errOrRes.name === "AbortError" || /\babort(?:ed)?\b|\btimed?\s*out\b/i.test(msg))) {
    return false;
  }
  if (typeof errOrRes === "object" && "ok" in errOrRes) {
    return errOrRes.ok === false && errOrRes.offline === true && (Number(errOrRes.status) || 0) === 0;
  }
  return TRANSIENT_NET_ERR_RE.test(msg);
}

function _sleepWithHostTimer(ms) {
  const setTimer = BinaryMediaSpecHydrator.bindHostCallable(globalThis.setTimeout, globalThis);
  return new Promise((resolve) => setTimer(resolve, Math.max(0, Number(ms) || 0)));
}

/** Client for all hodo-serve HTTP routes including /sprint-ledger, /report-issue, /ingest, and /probe. */
export class HodoBridgeClient {
  /** Bind base URL, client ID, fetch/relay/sleep seams, and session context. */
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || GemxConfig.BRIDGE.DEFAULT_URL).replace(/\/+$/, "");
    this.clientId = String(opts.clientId || GemxConfig.BRIDGE.CLIENT_ID);
    this.fetchFn = BinaryMediaSpecHydrator.bindHostCallable(opts.fetchFn || globalThis.fetch, globalThis);
    this.sleepFn = typeof opts.sleepFn === "function"
      ? BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis)
      : null;
    this.retryDelaysMs = Array.isArray(opts.retryDelaysMs) ? opts.retryDelaysMs.slice() : null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.lastStatusData = null;
    this.sessionId = opts.sessionId ? String(opts.sessionId).trim() : null;
    this.tabId = opts.tabId !== undefined && opts.tabId !== null && typeof opts.tabId !== "boolean" ? opts.tabId : null;
    this.chatScope = opts.chatScope ? String(opts.chatScope).trim() : null;
    this.getChatScope = typeof opts.getChatScope === "function" ? opts.getChatScope : null;
  }

  /** Updates default session_id, tab_id, and chat_scope provenance attached to bridge mutations. */
  setSessionContext(ctx = {}) {
    if (!ctx || typeof ctx !== "object") return;
    if (ctx.tabId !== undefined && typeof ctx.tabId !== "boolean") {
      this.tabId = ctx.tabId;
    }
    if (ctx.sessionId !== undefined) {
      const cleanSess = String(ctx.sessionId || "").trim();
      this.sessionId = cleanSess || (this.tabId !== null ? `gemx:${this.tabId}` : null);
    } else if (!this.sessionId && this.tabId !== null) {
      this.sessionId = `gemx:${this.tabId}`;
    }
    if (ctx.chatScope !== undefined) {
      this.chatScope = ctx.chatScope ? String(ctx.chatScope).trim() : null;
    }
    if (typeof ctx.getChatScope === "function") {
      this.getChatScope = ctx.getChatScope;
    }
  }

  _resolveEffectiveProvenance(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const rawTab = src.tabId !== undefined ? src.tabId : src.tab_id !== undefined ? src.tab_id : this.tabId;
    const tabId = rawTab !== undefined && rawTab !== null && typeof rawTab !== "boolean" ? rawTab : null;
    const rawSess = src.sessionId !== undefined ? src.sessionId : src.session_id !== undefined ? src.session_id : this.sessionId;
    const sessionId =
      rawSess !== undefined && rawSess !== null && String(rawSess).trim()
        ? String(rawSess).trim()
        : tabId !== null ? `gemx:${tabId}` : null;
    let rawScope = src.chatScope !== undefined ? src.chatScope : src.chat_scope !== undefined ? src.chat_scope : this.chatScope;
    if (!rawScope && typeof this.getChatScope === "function") {
      try { rawScope = this.getChatScope(); } catch (_) { rawScope = null; }
    }
    const chatScope = rawScope !== undefined && rawScope !== null && String(rawScope).trim() ? String(rawScope).trim() : null;
    return { sessionId, tabId, chatScope };
  }

  _attachProvenanceFields(targetBody, opts = {}) {
    const { sessionId, tabId, chatScope } = this._resolveEffectiveProvenance(opts);
    if (sessionId !== null) targetBody.session_id = sessionId;
    if (tabId !== null) targetBody.tab_id = tabId;
    if (chatScope !== null) targetBody.chat_scope = chatScope;
    return targetBody;
  }

  /** Parse # METACLAW manifest rows into {rel_path, lines, bytes, sha256_12}. */
  static parseBundleManifestEntries(bundleContent = "") {
    const text = String(bundleContent || "");
    if (!text) return [];
    const sepIdx = text.indexOf("\n" + "=".repeat(88));
    const headerSlice = sepIdx !== -1 ? text.slice(0, sepIdx) : text.slice(0, MAX_MANIFEST_HEADER_CHARS);
    const entries = [];
    const re = new RegExp(BUNDLE_MANIFEST_ROW_RE.source, "gm");
    let m;
    while ((m = re.exec(headerSlice)) !== null) {
      entries.push({
        rel_path: m[1].trim(),
        lines: parseInt(m[2].replace(/,/g, ""), 10) || 0,
        bytes: parseInt(m[3].replace(/,/g, ""), 10) || 0,
        sha256_12: m[4].toLowerCase(),
      });
    }
    return entries;
  }

  /** Builds a {rel_path: sha256_12} lookup map from a # METACLAW bundle or pack header. */
  static parseBundleManifestHashes(bundleContent = "") {
    const map = {};
    for (const entry of HodoBridgeClient.parseBundleManifestEntries(bundleContent)) {
      map[entry.rel_path] = entry.sha256_12;
    }
    return map;
  }

  /** Normalizes Chrome extension relay and Illegal invocation errors safely. */
  static formatRuntimeError(err) {
    return SprintRecoveryCleaner.normalizeBridgeError(err);
  }

  static RETRY_DELAYS_MS = DEFAULT_RETRY_DELAYS_MS;
  static RETRYABLE_ROUTES = Object.freeze(Array.from(RETRYABLE_ROUTES));

  /** Execute a JSON or binary HTTP request with 3-attempt transient retry. */
  static async performHttpRequest({
    baseUrl = GemxConfig.BRIDGE.DEFAULT_URL, method = "GET", route = "/ping", body = null,
    timeoutMs = GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS, clientId = GemxConfig.BRIDGE.CLIENT_ID,
    fetchFn = globalThis.fetch, responseType = "json", sleepFn = null, retryDelaysMs = null,
  }) {
    const boundFetch = BinaryMediaSpecHydrator.bindHostCallable(fetchFn, globalThis);
    if (typeof boundFetch !== "function") {
      return { ok: false, status: 0, offline: true, error: "fetch API unavailable." };
    }
    const setTimer = BinaryMediaSpecHydrator.bindHostCallable(globalThis.setTimeout, globalThis);
    const clearTimer = BinaryMediaSpecHydrator.bindHostCallable(globalThis.clearTimeout, globalThis);
    const effSleep = typeof sleepFn === "function" ? sleepFn : _sleepWithHostTimer;
    const canonRoute = _normalizeBridgeRoute(route);
    const delays = RETRYABLE_ROUTES.has(canonRoute)
      ? (Array.isArray(retryDelaysMs) ? retryDelaysMs : DEFAULT_RETRY_DELAYS_MS)
      : [];
    const cleanBase = String(baseUrl || GemxConfig.BRIDGE.DEFAULT_URL).replace(/\/+$/, "");
    const rStr = String(route || "");
    const targetUrl = /^https?:\/\//i.test(rStr) ? rStr : cleanBase + (rStr.startsWith("/") ? rStr : `/${rStr}`);
    const wantBinary = responseType === "binary";
    const upperMethod = String(method || "GET").toUpperCase();
    const serializedBody = body !== null && body !== undefined && upperMethod !== "GET" ? JSON.stringify(body) : null;
    const waitCap = Math.max(500, Number(timeoutMs) || 15000);
    const timeoutMsg = `TimeoutError: ${upperMethod} ${canonRoute} timed out after ${waitCap}ms`;

    for (let attempt = 0; attempt <= delays.length; attempt++) {
      let timedOut = false;
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller && setTimer ? setTimer(() => {
        timedOut = true;
        controller.abort(Object.assign(new Error(timeoutMsg), { name: "TimeoutError" }));
      }, waitCap) : null;
      const headers = { Accept: wantBinary ? "*/*" : "application/json", [GemxConfig.BRIDGE.CLIENT_HEADER]: clientId };
      if (serializedBody !== null) headers["Content-Type"] = "application/json";
      const init = { method: upperMethod, headers, ...(controller ? { signal: controller.signal } : {}), ...(serializedBody !== null ? { body: serializedBody } : {}) };
      try {
        const resp = await boundFetch(targetUrl, init);
        if (wantBinary) return await BinaryMediaSpecHydrator.readBinaryFetchResponse(resp);
        const data = await resp.json().catch(() => ({}));
        return { ok: resp.ok && data.ok !== false, status: resp.status, offline: false, data, error: resp.ok ? null : data.error || `HTTP ${resp.status}` };
      } catch (err) {
        const formatted = HodoBridgeClient.formatRuntimeError(err);
        if (formatted.invalidated || formatted.illegalInvocation) {
          return {
            ok: false, status: 0, offline: false, invalidated: formatted.invalidated,
            ...(formatted.illegalInvocation ? { illegalInvocation: true } : {}), data: null, error: formatted.message,
          };
        }
        if (attempt < delays.length && _isTransientBridgeError(err, timedOut)) {
          await effSleep(Math.max(0, Number(delays[attempt]) || 0));
          continue;
        }
        const errMsg = timedOut ? timeoutMsg : err?.message || "hodo bridge unreachable";
        return { ok: false, status: 0, offline: true, ...(timedOut ? { timedOut: true } : {}), data: null, error: errMsg };
      } finally {
        if (timer && clearTimer) clearTimer(timer);
      }
    }
    return { ok: false, status: 0, offline: true, data: null, error: "hodo bridge unreachable" };
  }

  async _request(method, route, body = null, timeoutMs = GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS, extra = null) {
    const responseType = extra?.responseType || "json";
    if (typeof this.runtimeMessenger === "function") {
      const chromeRt = globalThis.chrome?.runtime || null;
      const messenger = chromeRt && this.runtimeMessenger === chromeRt.sendMessage
        ? (...args) => Reflect.apply(this.runtimeMessenger, chromeRt, args)
        : this.runtimeMessenger;
      try {
        const res = await messenger({
          type: GemxConfig.MSG.BRIDGE_REQUEST, baseUrl: this.baseUrl, method, route, body, timeoutMs,
          clientId: this.clientId, ...(responseType !== "json" ? { responseType } : {}),
        });
        if (res && typeof res === "object") {
          if (res.ok === false && !res.illegalInvocation && SprintRecoveryCleaner.isIllegalInvocationError(res.error)) {
            const norm = HodoBridgeClient.formatRuntimeError(res.error);
            return { ...res, offline: false, invalidated: false, illegalInvocation: true, error: norm.message };
          }
          return res;
        }
      } catch (err) {
        const formatted = HodoBridgeClient.formatRuntimeError(err);
        return {
          ok: false, status: 0, offline: !formatted.invalidated && !formatted.illegalInvocation,
          invalidated: formatted.invalidated, ...(formatted.illegalInvocation ? { illegalInvocation: true } : {}),
          data: null, error: formatted.message,
        };
      }
    }
    return await HodoBridgeClient.performHttpRequest({
      baseUrl: this.baseUrl, method, route, body, timeoutMs, clientId: this.clientId,
      fetchFn: this.fetchFn, responseType, sleepFn: extra?.sleepFn || this.sleepFn,
      retryDelaysMs: extra?.retryDelaysMs || this.retryDelaysMs,
    });
  }

  /** Pings GET /ping to verify hodo-serve liveness and version. */
  async ping() {
    return await this._request("GET", "/ping", null, 3500);
  }

  /** Queries GET /capabilities for host OS sandbox and optional sibling repo status. */
  async getCapabilities(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const res = await this._request("GET", "/capabilities", null, Number(src.timeoutMs) || 5000);
    if (res && res.ok && res.data && typeof res.data === "object") {
      this.lastCapabilitiesData = res.data;
    }
    return res;
  }

  _buildProvenanceQueryRoute(baseRoute, opts = {}) {
    const { sessionId, tabId, chatScope } = this._resolveEffectiveProvenance(opts);
    const params = [];
    if (sessionId !== null) params.push("session_id=" + encodeURIComponent(String(sessionId)));
    if (tabId !== null) params.push("tab_id=" + encodeURIComponent(String(tabId)));
    if (chatScope !== null) params.push("chat_scope=" + encodeURIComponent(String(chatScope)));
    return params.length > 0 ? `${baseRoute}?${params.join("&")}` : baseRoute;
  }

  /** Queries GET /status and caches lastStatusData (including active_operation and scoped receipts). */
  async getStatus(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const route = this._buildProvenanceQueryRoute("/status", src);
    const res = await this._request("GET", route, null, Number(src.timeoutMs) || 5000);
    if (res && res.ok && res.data && typeof res.data === "object") {
      this.lastStatusData = res.data;
    } else if (res && res.offline) {
      this.lastStatusData = null;
    }
    return res;
  }

  /** Fetches curated workspace bundles, inventories, docs, specs, issues, and packs via GET /workspace-files. */
  async listWorkspaceFiles() {
    return await this._request("GET", "/workspace-files", null, 8000);
  }

  /** Loads canonical config/prompts/*.md templates via GET /prompts. */
  async getPrompts() {
    return await this._request("GET", "/prompts", null, 6000);
  }

  /** Loads root/project AGENTS.md briefings and runtime profiles via GET /prompt-registry. */
  async getPromptRegistry(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const params = [];
    if (src.profile) params.push("profile=" + encodeURIComponent(String(src.profile).trim()));
    if (Array.isArray(src.projects) && src.projects.length > 0) {
      params.push("projects=" + encodeURIComponent(src.projects.join(",")));
    } else if (typeof src.projects === "string" && src.projects.trim()) {
      params.push("projects=" + encodeURIComponent(src.projects.trim()));
    }
    const route = params.length > 0 ? "/prompt-registry?" + params.join("&") : "/prompt-registry";
    return await this._request("GET", route, null, Number(src.timeoutMs) || 6000);
  }

  /** Lists 3-tier project and workflow Quick-Seed presets via GET /presets. */
  async getPresets(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const params = [];
    for (const key of ["project", "tier", "profile"]) {
      if (src[key]) params.push(key + "=" + encodeURIComponent(String(src[key]).trim()));
    }
    const route = params.length > 0 ? "/presets?" + params.join("&") : "/presets";
    return await this._request("GET", route, null, Number(src.timeoutMs) || 8000);
  }

  /** Resolves and packs a 3-tier Quick-Seed preset via POST /seed-preset. */
  async seedPreset(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = {
        preset_id: src.presetId ?? src.preset_id ?? null, project: src.project ?? null,
        tier: src.tier ?? null, profile: src.profile ?? null, mode: src.mode ?? "auto",
        pack_name: src.packName ?? src.pack_name ?? null, gear: src.gear ?? null,
        include_audit_suffix: src.includeAuditSuffix !== undefined ? Boolean(src.includeAuditSuffix)
        : src.include_audit_suffix !== false,
        steering_note: String(src.steeringNote ?? src.steering_note ?? "")
    };
    this._attachProvenanceFields(payload, src);
    return await this._request(
        "POST", "/seed-preset", payload,
        Number(src.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS
    );
  }

  /** Retrieves the latest chat-scoped unit-test run metadata and output log via GET /test-output. */
  async getLastTestOutput(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const route = this._buildProvenanceQueryRoute("/test-output", src);
    return await this._request("GET", route, null, Number(src.timeoutMs) || 8000);
  }

  /** Marks last_test_run.json acknowledged in-place via POST /ack-test-run. */
  async ackTestRun(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = {};
    if (src.mtime !== undefined && src.mtime !== null && typeof src.mtime !== "boolean") payload.mtime = Number(src.mtime);
    const tid = src.testRunId ?? src.test_run_id;
    if (tid !== undefined && tid !== null && typeof tid !== "boolean") payload.test_run_id = Number(tid);
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/ack-test-run", payload, Number(src.timeoutMs) || 5000);
  }

  /** Persists a sanitized <= 16 KB DOM skeleton snapshot via POST /ui-snapshot. */
  async saveUiSnapshot(snapshot, opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const snapObj = snapshot && typeof snapshot === "object" ? snapshot : {};
    const payload = {
      snapshot: snapObj,
      reason: String(src.reason || snapObj.reason || "manual_snap"),
    };
    this._attachProvenanceFields(payload, src);
    return await this._request(
        "POST", "/ui-snapshot", payload,
        Number(src.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS
    );
  }

  /** Records a black-box diagnostic issue bundle + LATEST_ISSUE.txt via POST /report-issue. */
  async reportIssue(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = {
      note: String(src.note || ""), source: String(src.source || "gemx-hud"),
      page_state: String(src.pageState ?? src.page_state ?? ""), sprint_id: src.sprintId ?? src.sprint_id ?? null,
      ui_snapshot: src.uiSnapshot ?? src.ui_snapshot ?? null,
      flight_events: Array.isArray(src.flightEvents) ? src.flightEvents : Array.isArray(src.flight_events) ? src.flight_events : null,
      console_errors: Array.isArray(src.consoleErrors) ? src.consoleErrors : Array.isArray(src.console_errors) ? src.console_errors : null,
      extra_context: src.extraContext ?? src.extra_context ?? null,
    };
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/report-issue", payload, Number(src.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS);
  }

  /** Queries or mutates headless SprintStateLedger state via POST /sprint-ledger. */
  async sprintLedger(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = { op: String(src.op || "get") };
    const sprintId = src.sprintId ?? src.sprint_id;
    if (sprintId !== undefined && sprintId !== null && String(sprintId).trim()) payload.sprint_id = String(sprintId).trim();
    if (src.manifest && typeof src.manifest === "object") payload.manifest = src.manifest;
    if (src.update && typeof src.update === "object") payload.update = src.update;
    const batchId = src.batchId ?? src.batch_id;
    if (batchId !== undefined && batchId !== null) payload.batch_id = batchId;
    const batchIndex = src.batchIndex ?? src.batch_index;
    if (Number.isInteger(batchIndex)) payload.batch_index = batchIndex;
    const turnNum = src.manifestTurnNumber ?? src.manifest_turn_number;
    if (Number.isInteger(turnNum)) payload.manifest_turn_number = turnNum;
    if (typeof src.passed === "boolean") payload.passed = src.passed;
    const forceReset = src.forceReset !== undefined ? src.forceReset : src.force_reset;
    if (typeof forceReset === "boolean") payload.force_reset = forceReset;
    if (src.status) payload.status = String(src.status);
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/sprint-ledger", payload, Number(src.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS);
  }

  /** Sync session Read/Write sets, compaction flags, and leases via bridge. */
  async sessionSync(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = {};
    const sprintId = src.sprintId ?? src.sprint_id;
    if (sprintId !== undefined && sprintId !== null && String(sprintId).trim()) payload.sprint_id = String(sprintId).trim();
    const batchId = src.batchId ?? src.batch_id;
    if (batchId !== undefined && batchId !== null && String(batchId).trim()) payload.batch_id = String(batchId).trim();
    if (src.status) payload.status = String(src.status);
    const turnCount = src.turnCount ?? src.turn_count;
    if (Number.isInteger(turnCount)) payload.turn_count = turnCount;
    if (typeof src.compacted === "boolean") payload.compacted = src.compacted;
    const compTurn = src.compactedAtTurn ?? src.compacted_at_turn;
    if (Number.isInteger(compTurn)) payload.compacted_at_turn = compTurn;
    for (const [ck, sk] of [["readFiles", "read_files"], ["plannedWrites", "planned_writes"], ["inFlightWrites", "in_flight_writes"], ["completedFiles", "completed_files"], ["expectedFiles", "expected_files"]]) {
      const val = src[ck] !== undefined ? src[ck] : src[sk];
      if (Array.isArray(val)) payload[sk] = val;
    }
    const ttl = src.ttlSec ?? src.ttl_sec;
    if (Number.isFinite(ttl) && ttl > 0) payload.ttl_sec = Number(ttl);
    if (src.forceLease || src.force_lease) payload.force_lease = true;
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/session-sync", payload, Number(src.timeoutMs) || 8000);
  }

  /** Releases completed file leases or reaps all session leases via POST /release-leases. */
  async releaseLeases(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = {};
    if (Array.isArray(src.files)) payload.files = src.files;
    if (src.reason) payload.reason = String(src.reason);
    if (typeof src.removeSession === "boolean") {
      payload.remove_session = src.removeSession;
    } else if (typeof src.remove_session === "boolean") {
      payload.remove_session = src.remove_session;
    }
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/release-leases", payload, Number(src.timeoutMs) || 6000);
  }

  /** Reads a single workspace-relative UTF-8 file via POST /read-file. */
  async readWorkspaceFile(relPath, opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = { rel_path: relPath };
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/read-file", payload, Number(src.timeoutMs) || 15000);
  }

  /** Read 1..12 safe workspace files or a [READ] block via POST /read-files. */
  async readFiles(opts = {}, extraOpts = {}) {
    let payload = {};
    const baseSrc = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
    const provSrc = { ...baseSrc, ...(extraOpts && typeof extraOpts === "object" ? extraOpts : {}) };
    if (Array.isArray(opts)) payload = { files: opts };
    else if (typeof opts === "string") payload = { raw_text: opts };
    else if (opts && typeof opts === "object") {
      if (Array.isArray(opts.files)) payload.files = opts.files;
      if (opts.rawText !== undefined || opts.raw_text !== undefined) payload.raw_text = String(opts.rawText ?? opts.raw_text ?? "");
    }
    const timeoutMs = Number(provSrc.timeoutMs) > 0 ? Number(provSrc.timeoutMs) : GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS;
    const rawTurn = provSrc.turnNumber ?? provSrc.turn_number ?? provSrc.turn;
    if (rawTurn !== undefined && rawTurn !== null && typeof rawTurn !== "boolean") {
      const parsedTurn = Number(rawTurn);
      if (Number.isInteger(parsedTurn) && parsedTurn >= 1) payload.turn_number = parsedTurn;
    }
    this._attachProvenanceFields(payload, provSrc);
    return await this._request("POST", "/read-files", payload, timeoutMs);
  }

  /** Reconciles sprint expected_files, disk hashes, and SprintStateLedger state via POST /reconcile-sprint. */
  async reconcileSprint(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const rawEpoch = src.startedAtEpoch ?? src.started_at_epoch;
    const parsedEpoch =
      rawEpoch !== undefined && rawEpoch !== null && rawEpoch !== "" && typeof rawEpoch !== "boolean"
        ? Number(rawEpoch)
        : 0;
    const startedAtEpoch = Number.isFinite(parsedEpoch) && parsedEpoch >= 0 ? parsedEpoch : 0;
    const rawExpected = Array.isArray(src.expectedFiles)
      ? src.expectedFiles
      : Array.isArray(src.expected_files)
      ? src.expected_files
      : null;
    const payload = { sprint_id: String(src.sprintId ?? src.sprint_id ?? ""), started_at_epoch: startedAtEpoch, expected_files: rawExpected };
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/reconcile-sprint", payload, Number(src.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS);
  }

  /** Atomically claims a pending CLI --sprint launch item via POST /claim-sprint-launch. */
  async claimSprintLaunch(launchId = null, opts = {}) {
    const isObj = launchId && typeof launchId === "object";
    const resolvedId = isObj ? launchId.launchId ?? launchId.launch_id ?? null : launchId;
    const timeoutMs = Number((isObj && launchId.timeoutMs) || opts?.timeoutMs) || 45000;
    const cleanId = typeof resolvedId === "string" && resolvedId.trim() ? resolvedId.trim() : null;
    return await this._request("POST", "/claim-sprint-launch", { launch_id: cleanId }, timeoutMs);
  }

  /** Persists post-sprint manual actions to tasks/data/LAST_SPRINT_ACTIONS.md via POST /complete-sprint. */
  async completeSprint(payload = {}, opts = {}) {
    const src = payload && typeof payload === "object" ? payload : {};
    const body = {
      sprint_id: String(src.sprintId ?? src.sprint_id ?? ""),
      title: String(src.title ?? ""),
      manual_actions: Array.isArray(src.manualActions) ? src.manualActions : Array.isArray(src.manual_actions) ? src.manual_actions : [],
      completed_batches: Array.isArray(src.completedBatches) ? src.completedBatches : Array.isArray(src.completed_batches) ? src.completed_batches : [],
    };
    const timeoutMs = Number(src.timeoutMs || opts?.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS;
    return await this._request("POST", "/complete-sprint", body, timeoutMs);
  }

  /** Packs or disambiguates workspace files and @bundle/@issue shorthands via POST /pack. */
  async packFiles(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const files = Array.isArray(src.files) ? src.files : [];
    const payload = {
      files,
      mode: String(src.mode || "auto"),
      pack_name: String(src.packName || src.pack_name || "attach_pack.txt"),
    };
    this._attachProvenanceFields(payload, src);
    return await this._request(
        "POST", "/pack", payload, Number(src.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS
    );
  }

  /** Streams a workspace binary media file via GET /raw-file across direct fetch or MV3 relay. */
  async fetchRawFile(relPathOrUrl, opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const route = BinaryMediaSpecHydrator.normalizeRawFileRoute(relPathOrUrl);
    if (!route) return { ok: false, status: 400, offline: false, error: "Missing rel_path for /raw-file." };
    const timeoutMs = Number(src.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS || 60000;
    const res = await this._request("GET", route, null, timeoutMs, { responseType: "binary" });
    return BinaryMediaSpecHydrator.normalizeRawFetchResult(relPathOrUrl, res, src);
  }

  /** Queries sub-40ms OO headroom, PATCH/FILE mode, and impacted tests via POST /batch-preflight. */
  async batchPreflight(opts = {}) {
    const src = Array.isArray(opts) ? { files: opts } : opts && typeof opts === "object" ? opts : {};
    const files = Array.isArray(src.files) ? src.files : Array.isArray(src.expectedFiles) ? src.expectedFiles : Array.isArray(src.expected_files) ? src.expected_files : [];
    const payload = { files };
    const batchId = src.batchId ?? src.batch_id;
    if (batchId !== undefined && batchId !== null && String(batchId).trim()) payload.batch_id = String(batchId).trim();
    if (src.gear) payload.gear = String(src.gear).trim();
    const rawProjs = src.targetProjects ?? src.target_projects;
    if (Array.isArray(rawProjs)) payload.target_projects = rawProjs;
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/batch-preflight", payload, Number(src.timeoutMs) || 5000);
  }

  /** Archives a multi-turn Gemini conversation and thinking traces into mxy.qs via POST /archive-chat. */
  async archiveChat(payload = {}, opts = {}) {
    const src = payload && typeof payload === "object" ? { ...payload } : {};
    this._attachProvenanceFields(src, opts);
    return await this._request("POST", "/archive-chat", src, Number(opts?.timeoutMs || src.timeoutMs) || GemxConfig.BRIDGE.ARCHIVE_CHAT_TIMEOUT_MS || 90000);
  }

  /** Archives a single settled or pre-wipe aborted Gemini turn into mxy.qs via POST /archive-turn. */
  async archiveTurn(payload = {}, opts = {}) {
    const src = payload && typeof payload === "object" ? { ...payload } : {};
    this._attachProvenanceFields(src, opts);
    return await this._request("POST", "/archive-turn", src, Number(opts?.timeoutMs || src.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS);
  }

  /** Counts Gemini tokens via POST /count-tokens using pure-Rust GeminiTokenCounter. */
  async countTokens(payloadOrText = "", opts = {}) {
    const body =
      typeof payloadOrText === "string"
        ? { text: payloadOrText }
        : Array.isArray(payloadOrText)
          ? { texts: payloadOrText }
          : { ...(payloadOrText || {}) };
    if (opts && typeof opts === "object") {
      if (opts.isCode !== undefined && body.is_code === undefined) body.is_code = Boolean(opts.isCode);
      if (opts.preferOnline !== undefined && body.prefer_online === undefined) body.prefer_online = Boolean(opts.preferOnline);
      if (opts.model && !body.model) body.model = String(opts.model);
    }
    this._attachProvenanceFields(body, opts);
    return await this._request("POST", "/count-tokens", body, Number(opts?.timeoutMs) || GemxConfig.BRIDGE.REQUEST_TIMEOUT_MS);
  }

  /** Applies Mode B capture via POST /ingest with quarantine/turn options. */
  async ingestCapture(rawText, opts = {}) {
    const payload = {
      raw_text: String(rawText || ""), source_label: String(opts.sourceLabel || "gemx-hud"),
      base_hashes: opts.baseHashes || null, force_overwrite: Boolean(opts.forceOverwrite),
      allow_high_risk: Boolean(opts.allowHighRisk), run_tests: Boolean(opts.runTests), draft: Boolean(opts.draft),
      authorized_control_plane_files: Array.isArray(opts.authorizedControlPlaneFiles) ? opts.authorizedControlPlaneFiles : null,
      sync_common_targets: Array.isArray(opts.syncCommonTargets) ? opts.syncCommonTargets : null,
    };
    const mq = opts.mergeQuarantine !== undefined ? opts.mergeQuarantine : opts.merge_quarantine;
    if (typeof mq === "boolean") payload.merge_quarantine = mq;
    for (const [k, v] of [["quarantine_id", opts.quarantineId ?? opts.quarantine_id], ["sprint_id", opts.sprintId ?? opts.sprint_id], ["batch_id", opts.batchId ?? opts.batch_id]]) {
      const clean = String(v ?? "").trim();
      if (clean) payload[k] = clean;
    }
    const rawTurn = opts.turnNumber ?? opts.turn_number;
    if (rawTurn !== null && rawTurn !== "" && typeof rawTurn !== "boolean" && Number.isInteger(Number(rawTurn)) && Number(rawTurn) > 0) payload.turn_number = Number(rawTurn);
    const symHashes = opts.symbolBaseHashes ?? opts.symbol_base_hashes;
    if (symHashes && typeof symHashes === "object") payload.symbol_base_hashes = symHashes;
    this._attachProvenanceFields(payload, opts);
    return await this._request("POST", "/ingest", payload, Number(opts.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS);
  }

  /** Promotes repaired quarantine shard files via POST /apply-quarantine. */
  async applyQuarantine(opts = {}) {
    const payload = {
      source_label: String(opts.sourceLabel || "gemx-quarantine"), base_hashes: opts.baseHashes || null,
      force_overwrite: Boolean(opts.forceOverwrite), allow_high_risk: Boolean(opts.allowHighRisk),
      run_tests: Boolean(opts.runTests), draft: Boolean(opts.draft),
      authorized_control_plane_files: Array.isArray(opts.authorizedControlPlaneFiles) ? opts.authorizedControlPlaneFiles : null,
      sync_common_targets: Array.isArray(opts.syncCommonTargets) ? opts.syncCommonTargets : null,
    };
    for (const [k, v] of [["quarantine_id", opts.quarantineId ?? opts.quarantine_id], ["sprint_id", opts.sprintId ?? opts.sprint_id]]) {
      const clean = String(v ?? "").trim();
      if (clean) payload[k] = clean;
    }
    const rawTurn = opts.turnNumber ?? opts.turn_number;
    if (rawTurn !== null && rawTurn !== "" && typeof rawTurn !== "boolean" && Number.isInteger(Number(rawTurn)) && Number(rawTurn) > 0) payload.turn_number = Number(rawTurn);
    this._attachProvenanceFields(payload, opts);
    return await this._request("POST", "/apply-quarantine", payload, Number(opts.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS);
  }

  /** Opens a workspace-contained file or quarantine ERRORS.txt via POST /open-in-emacs. */
  async openInEmacs(opts = {}) {
    const src = typeof opts === "string" ? { relPath: opts } : (opts && typeof opts === "object" ? opts : {});
    const payload = {};
    const rel = src.relPath ?? src.rel_path ?? src.path;
    if (rel !== undefined && rel !== null) payload.rel_path = String(rel);
    if (src.line !== undefined && src.line !== null && typeof src.line !== "boolean") payload.line = Number(src.line) || 1;
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/open-in-emacs", payload, Number(src.timeoutMs) || 5000);
  }

  /** Execute jailed unit tests and static verifiers via POST /run-tests. */
  async runTests(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const rawChanged = Array.isArray(src.changedFiles) ? src.changedFiles : src.changed_files;
    const changed = Array.isArray(rawChanged)
      ? Array.from(new Set(rawChanged.map((p) => String(p || "").trim()).filter(Boolean)))
      : null;
    const payload = {
      projects: Array.isArray(src.projects) ? src.projects : null,
      all_projects: Boolean(src.allProjects || src.all),
      run_static_checks: src.runStaticChecks !== false,
      include_output: Boolean(src.includeOutput),
    };
    if (changed?.length && !payload.all_projects) payload.changed_files = changed;
    const rawSkipOo = src.skipOoGranularity !== undefined ? src.skipOoGranularity : src.skip_oo_granularity;
    if (rawSkipOo !== undefined && rawSkipOo !== null) payload.skip_oo_granularity = Boolean(rawSkipOo);
    const sprintId = src.sprintId ?? src.sprint_id;
    if (sprintId !== undefined && sprintId !== null && String(sprintId).trim()) payload.sprint_id = String(sprintId).trim();
    this._attachProvenanceFields(payload, src);
    const defTimeout = Number(GemxConfig.BRIDGE.WORKSPACE_TEST_TIMEOUT_MS) || 300000;
    return await this._request("POST", "/run-tests", payload, Number(src.timeoutMs) > 0 ? Number(src.timeoutMs) : defTimeout);
  }

  /** Executes or validates a [PROBE] diagnostic block via POST /probe. */
  async runProbe(rawText, opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const rawRound = src.probeRound ?? src.probe_round;
    const rawMax = src.maxRounds ?? src.max_rounds;
    const payload = {
      raw_text: String(rawText || ""),
      allow_non_allowlist: Boolean(src.allowNonAllowlist),
      allow_catastrophic: Boolean(src.allowCatastrophic),
      approved_commands: src.approvedCommands || null,
      human_responses: src.humanResponses || null,
      use_sandbox: src.useSandbox !== false,
      gear_tag: String(src.gearTag || "[HIGH]"),
      probe_round: Number.isFinite(rawRound) ? Number(rawRound) : null,
      max_rounds: Number.isFinite(rawMax) ? Number(rawMax) : GemxConfig.UI.MAX_AUTO_PROBE_ROUNDS,
    };
    const rawReads = Array.isArray(src.readFiles) ? src.readFiles : src.read_files;
    if (Array.isArray(rawReads)) {
      const cleanReads = Array.from(
        new Set(rawReads.map((p) => String(p || "").trim()).filter(Boolean))
      );
      if (cleanReads.length > 0) payload.read_files = cleanReads;
    }
    const rawTurn = src.turnNumber ?? src.turn_number ?? src.turn;
    if (rawTurn !== undefined && rawTurn !== null && rawTurn !== "" && typeof rawTurn !== "boolean") {
      const parsedTurn = Math.trunc(Number(rawTurn));
      if (Number.isFinite(parsedTurn)) {
        payload.turn_number = Math.max(1, parsedTurn);
      }
    }
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/probe", payload, Number(src.timeoutMs) || GemxConfig.BRIDGE.INGEST_TIMEOUT_MS);
  }

  /** Enqueues, claims, lists, peeks, or acknowledges outbound items via POST /composer-queue. */
  async composerQueue(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = { action: String(src.action || "peek") };
    if (src.prompt !== undefined) payload.prompt = String(src.prompt);
    for (const k of ["mode", "target", "gear", "error"]) { if (src[k]) payload[k] = String(src[k]); }
    if (Array.isArray(src.files)) payload.files = src.files;
    if (Array.isArray(src.fileSpecs || src.file_specs)) payload.file_specs = src.fileSpecs || src.file_specs;
    if (Array.isArray(src.openTabs || src.open_tabs)) payload.open_tabs = src.openTabs || src.open_tabs;
    if (src.packName || src.pack_name) payload.pack_name = String(src.packName || src.pack_name);
    if (src.itemId ?? src.item_id) payload.item_id = String(src.itemId ?? src.item_id);
    if ((src.lastFocusedTabId ?? src.last_focused_tab_id) !== undefined) payload.last_focused_tab_id = src.lastFocusedTabId ?? src.last_focused_tab_id;
    for (const [ck, sk] of [["focusBrowser", "focus_browser"], ["shouldSend", "should_send"], ["includeTerminal", "include_terminal"], ["ok", "ok"], ["sent", "sent"], ["staged", "staged"], ["focused", "focused"]]) {
      if (typeof (src[ck] ?? src[sk]) === "boolean") payload[sk] = src[ck] ?? src[sk];
    }
    this._attachProvenanceFields(payload, src);
    return await this._request("POST", "/composer-queue", payload, Number(src.timeoutMs) || 8000);
  }

  /** Enqueues, lists, peeks, runs, sends, skips, or kills human-only items via POST /exec-queue. */
  async execQueue(opts = {}) {
    const src = opts && typeof opts === "object" ? opts : {};
    const payload = { action: String(src.action || "peek") };
    const sel = src.selector !== undefined ? src.selector : src.execId ?? src.exec_id;
    if (sel !== undefined && sel !== null) payload.selector = sel;
    if (src.rawText || src.raw_text) payload.raw_text = String(src.rawText ?? src.raw_text);
    for (const k of ["command", "cwd", "mode", "gear", "reason"]) { if (src[k]) payload[k] = String(src[k]); }
    for (const [ck, sk] of [["stageOutput", "stage_output"], ["focusBrowser", "focus_browser"], ["includeTerminal", "include_terminal"]]) {
      if (typeof (src[ck] ?? src[sk]) === "boolean") payload[sk] = src[ck] ?? src[sk];
    }
    this._attachProvenanceFields(payload, src);
    const defTimeout = payload.action === "run" || payload.action === "send" ? 300000 : 8000;
    return await this._request("POST", "/exec-queue", payload, Number(src.timeoutMs) || defTimeout);
  }

  /** Send a provenance-tagged request to an /email-* bridge route. */
  async emailRequest(method = "POST", route = "/email-read", payload = null, timeoutMs = 30000) {
    const body = String(method).toUpperCase() !== "GET" && payload && typeof payload === "object" ? this._attachProvenanceFields({ ...payload }, payload) : null;
    return await this._request(String(method || "GET").toUpperCase(), route, body, Number(timeoutMs) || 30000);
  }
}
