import { GemxConfig } from "./GemxConfig.js";
import { KvGuardAutoArm } from "./KvGuardAutoArm.js";
const FILE_PAD_TAIL_RE =
  /(?:^|\n)[ \t]*\[WMC-FILE-PAD\s+id=(F\d+)\s+file=([^\s:\]]+):\s*([0-9a-fA-F=\s]+)\][ \t]*$/i;
const FILE_PAD_LINE_END_RE =
  /\[WMC-FILE-PAD\s+id=F\d+\s+file=[^\s:\]]+:\s*[0-9a-fA-F=\s]+\](\r?\n?)$/i;

/** Normalizes an attachment filename identically to KvPossessionLedger file-pad sanitization. */
function sanitizePadFileName(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned || "attachment.txt";
}

/** Parses 1-based slot hex pairs from an object map or WMC-FILE-PAD trailer string. */
function parseFilePadSlots(rawSlots, padLine = "") {
  const slots = {};
  if (rawSlots && typeof rawSlots === "object") {
    for (const [k, v] of Object.entries(rawSlots)) {
      const idx = Number(k);
      if (Number.isFinite(idx) && idx >= 1 && typeof v === "string" && /^[0-9a-fA-F]{4,16}$/.test(v.trim())) {
        slots[idx] = v.trim().toLowerCase();
      }
    }
  }
  if (Object.keys(slots).length === 0 && typeof padLine === "string") {
    const pairRe = /(\d+)\s*=\s*([0-9a-fA-F]{4,16})/g;
    let m = null;
    while ((m = pairRe.exec(padLine)) !== null) {
      const idx = Number(m[1]);
      if (Number.isFinite(idx) && idx >= 1) slots[idx] = m[2].toLowerCase();
    }
  }
  return slots;
}

/** Sticky chrome.storage.local persistence and Top-Rail/Banner UI helper for GemX KV Guard. */
export class KvGuardStorageAndUiHelper {
  static STORAGE_KEY_KV_LEDGERS = "wmcGemxKvPossession_v1";
  static STORAGE_KEY_KV_GUARD_ENABLED = "wmcGemxKvGuardEnabled_v1";
  static MAX_PERSISTED_SCOPES = 64;
  static LABEL_ON = "Guard";
  static LABEL_PAUSED = "Guard";

  /** Initializes storage handles, default enabled state, snapshot cache, and UI callbacks. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.win = opts.win || globalThis.window || null;
    this.storage = opts.storage !== undefined ? opts.storage : globalThis.chrome?.storage?.local || null;
    this.tabId = opts.tabId !== undefined ? opts.tabId : null;
    this.chatScope = opts.chatScope || "";
    this.enabled = opts.defaultEnabled !== undefined ? Boolean(opts.defaultEnabled) : false;
    this.autoArmed = false;
    this.autoArmReason = "";
    this.savedSnapshots = {};
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.onToggleChange = typeof opts.onToggleChange === "function" ? opts.onToggleChange : null;
    this.els = { banner: null, msgSpan: null, rescueBtn: null, ignoreBtn: null, dismissBtn: null, toggleBtn: null };
    this._stylesMounted = false;
  }

  /** Returns Shadow-DOM CSS rules for the KV Guard toggle, dual-metric KV rail tones, and rescue banner. */
  static getStyles() {
    return [
      "@keyframes gemxCrimsonPulse { 0%, 100% { background: rgba(185, 28, 28, 0.96); box-shadow: 0 0 12px rgba(239, 68, 28, 0.8); } 50% { background: rgba(127, 29, 29, 0.96); box-shadow: 0 0 3px rgba(239, 68, 68, 0.35); } }",
      "#gxBtnKvGuardToggle.gx-kv-guard-on { border-color: rgba(52, 211, 153, 0.55); background: rgba(16, 185, 129, 0.16); color: #6ee7b7; }",
      "#gxBtnKvGuardToggle.gx-kv-guard-paused { border-color: rgba(248, 113, 113, 0.55); background: rgba(239, 68, 68, 0.16); color: #fca5a5; }",
      ".gemx-band.kv-ok { border-color: rgba(34, 197, 94, 0.65); }",
      ".gemx-band.kv-amber { border-color: rgba(245, 158, 11, 0.72); color: #fde68a; }",
      ".gemx-band.kv-paused { border-color: rgba(148, 163, 184, 0.55); color: #cbd5e1; }",
      ".gemx-band.kv-turn-red { border-color: rgba(248, 113, 113, 0.88); color: #fecaca; font-weight: 600; }",
      ".gemx-band.kv-compacted-flash { animation: gemxCrimsonPulse 1.15s infinite ease-in-out; border-color: #fca5a5; color: #fff1f2; font-weight: 700; }",
      ".gemx-toast.compacted-alert { display: none; align-items: center; gap: 8px; max-width: 780px; padding: 8px 12px; background: rgba(127, 29, 29, 0.97); border: 1px solid #f87171; color: #fee2e2; }",
      ".gemx-toast.compacted-alert.visible { display: flex; }",
    ].join("\n");
  }

  /** Formats the single-word Guard pill label for the Inspector Drawer header toggle. */
  static formatToggleLabel(enabled = false) {
    return enabled ? KvGuardStorageAndUiHelper.LABEL_ON : KvGuardStorageAndUiHelper.LABEL_PAUSED;
  }

  /** Returns true when scopeKey targets an ephemeral root route (/app, /u/N/app, or __root_app__). */
  static isRootScopeKey(scopeKey = "") {
    const clean = String(scopeKey || "").split("?")[0].split("#")[0].trim();
    return Boolean(clean && /^(?:__root_app__|(?:\/u\/\d+)?\/app\/?)$/i.test(clean));
  }

  /** Returns the next unused monotonic F{n} file-pad identifier for ledger without mutating state. */
  static computeNextFilePadId(ledger = null) {
    if (typeof ledger?.nextFilePadId === "function") {
      const cand = String(ledger.nextFilePadId() || "").trim().toUpperCase();
      if (/^F[1-9]\d*$/.test(cand)) return cand;
    }
    let maxNum = Math.max(0, Math.trunc(Number(ledger?._maxFilePadNumber) || 0));
    for (const fp of Array.isArray(ledger?.filePads) ? ledger.filePads : []) {
      const m = String(fp?.fileId || fp?.file_id || "").match(/^F([1-9]\d*)$/i);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    return `F${maxNum + 1}`;
  }

  /** Registers spec's file pad and rewrites colliding id=F{n} trailers when fileName differs. */
  static rewriteAndRegisterFileSpec(ledger, spec) {
    const empty = { added: false, rewritten: false, fileId: null, padLine: null };
    if (!ledger || !spec || typeof spec !== "object") return empty;
    const fpObj = spec.file_pad && typeof spec.file_pad === "object" ? spec.file_pad : null;
    const contentStr = typeof spec.content === "string" ? spec.content : "";
    const tailMatch = contentStr ? contentStr.replace(/\r\n?/g, "\n").trimEnd().match(FILE_PAD_TAIL_RE) : null;
    if (!fpObj && !tailMatch) return empty;

    const rawPadLine = fpObj?.pad_line || fpObj?.padLine || (tailMatch ? tailMatch[0].trim() : "");
    const slots = parseFilePadSlots(fpObj?.slots, tailMatch ? tailMatch[3] : rawPadLine);
    const keys = Object.keys(slots).map(Number).sort((a, b) => a - b);
    if (keys.length === 0) return empty;

    const rawId = fpObj?.file_id || fpObj?.fileId || fpObj?.id || tailMatch?.[1] || "";
    const idMatch = String(rawId).trim().toUpperCase().match(/^F?0*([1-9]\d*)$/);
    const reqId = idMatch ? `F${Number(idMatch[1])}` : KvGuardStorageAndUiHelper.computeNextFilePadId(ledger);
    const safeFile = sanitizePadFileName(fpObj?.file_name || fpObj?.fileName || fpObj?.file || tailMatch?.[2] || spec.name || "attachment.txt");
    const mkLine = (id) => `[WMC-FILE-PAD id=${id} file=${safeFile}: ${keys.map((k) => `${k}=${slots[k]}`).join(" ")}]`;
    const pads = Array.isArray(ledger.filePads) ? ledger.filePads : [];
    const existing = pads.find((p) => p.fileId === reqId);

    if (existing && existing.fileName !== safeFile) {
      const prev = pads.find((p) => p.fileName === safeFile && p.originalFileId === reqId && !keys.some((k) => p.slots?.[k] && p.slots[k] !== slots[k]));
      const newId = prev ? prev.fileId : KvGuardStorageAndUiHelper.computeNextFilePadId(ledger);
      const newLine = mkLine(newId);
      const beforeCount = pads.length;
      const entry = ledger.registerFilePad({ fileId: newId, originalFileId: reqId, fileName: safeFile, slots, padLine: newLine });
      if (entry) { entry.originalFileId = reqId; entry.rewritten = true; }
      if (fpObj) {
        spec.file_pad = {
          ...fpObj, file_id: newId, file_name: safeFile, slots: { ...slots }, pad_line: newLine,
          ...(fpObj.fileId !== undefined ? { fileId: newId } : {}),
          ...(fpObj.fileName !== undefined ? { fileName: safeFile } : {}),
          ...(fpObj.padLine !== undefined ? { padLine: newLine } : {}),
        };
      }
      if (contentStr && FILE_PAD_LINE_END_RE.test(contentStr)) {
        spec.content = contentStr.replace(FILE_PAD_LINE_END_RE, (_m, nl) => `${newLine}${nl || ""}`);
      }
      return { added: Boolean(entry) && pads.length > beforeCount, rewritten: true, fileId: newId, padLine: newLine };
    }

    const beforeCount = pads.length;
    const entry = ledger.registerFilePad({ fileId: reqId, fileName: safeFile, slots, padLine: rawPadLine || mkLine(reqId) });
    if (entry && !entry.originalFileId) entry.originalFileId = reqId;
    return { added: Boolean(entry) && (pads.length > beforeCount || Boolean(fpObj)), rewritten: false, fileId: entry?.fileId || reqId, padLine: entry?.padLine || rawPadLine };
  }

  /** Rehydrates DOM turns into ledger while preserving legacy duplicate-F1 variants across distinct files. */
  static rehydrateTurnsToleratingDupF1(ledger, domTurns = [], opts = {}) {
    if (!ledger || typeof ledger.rehydrateFromDomTurns !== "function") return null;
    const turns = Array.isArray(domTurns) ? domTurns : [];
    const seenById = new Map();
    const recordText = (txt) => {
      const m = String(txt || "").replace(/\r\n?/g, "\n").trimEnd().match(FILE_PAD_TAIL_RE);
      if (!m) return;
      const id = `F${Number(m[1].slice(1))}`;
      const fileName = sanitizePadFileName(m[2]);
      const slots = parseFilePadSlots(null, m[3]);
      if (Object.keys(slots).length === 0) return;
      if (!seenById.has(id)) seenById.set(id, []);
      const list = seenById.get(id);
      const prev = list.find((item) => item.fileName === fileName);
      if (prev) prev.slots = { ...prev.slots, ...slots };
      else list.push({ fileName, slots, padLine: m[0].trim() });
    };
    for (const tr of turns) {
      if (!tr || typeof tr !== "object") continue;
      recordText(tr.promptText ?? tr.userText ?? "");
      for (const att of Array.isArray(tr.attachedTexts) ? tr.attachedTexts : []) recordText(att);
    }
    const summary = ledger.rehydrateFromDomTurns(turns, opts);
    for (const [id, variants] of seenById.entries()) {
      if (variants.length <= 1) continue;
      const fp = (ledger.filePads || []).find((p) => p.fileId === id);
      if (!fp) continue;
      fp.fileName = variants[0].fileName;
      fp.slots = { ...variants[0].slots };
      fp.padLine = variants[0].padLine;
      if (!Array.isArray(fp.legacyVariants)) fp.legacyVariants = [];
      for (let i = 1; i < variants.length; i++) {
        const v = variants[i];
        const prev = fp.legacyVariants.find((lv) => lv.fileName === v.fileName);
        if (prev) prev.slots = { ...prev.slots, ...v.slots };
        else fp.legacyVariants.push({ fileName: v.fileName, slots: { ...v.slots }, padLine: v.padLine });
      }
    }
    return summary;
  }

  /** Returns true when outbound WMC-KV stamping and compaction verification are active. */
  isEnabled() {
    return Boolean(this.enabled);
  }

  /** Loads sticky KV Guard enabled flag, pending auto-arm tokens, and per-scope ledger snapshots. */
  loadPersistedState(onLoaded = null, opts = {}) {
    const kLedgers = KvGuardStorageAndUiHelper.STORAGE_KEY_KV_LEDGERS;
    const kEnabled = KvGuardStorageAndUiHelper.STORAGE_KEY_KV_GUARD_ENABLED;
    const kPending = KvGuardAutoArm.STORAGE_KEY_PENDING;
    if (!this.storage || typeof this.storage.get !== "function") {
      const out = { enabled: this.enabled, autoArmed: this.autoArmed, snapshots: this.savedSnapshots };
      if (typeof onLoaded === "function") onLoaded(out);
      return Promise.resolve(out);
    }
    let applied = false;
    const applyItems = (items) => {
      if (applied) return { enabled: this.enabled, autoArmed: this.autoArmed, snapshots: this.savedSnapshots };
      applied = true;
      const rawEnabled = items?.[kEnabled];
      if (typeof rawEnabled === "boolean") this.enabled = rawEnabled;
      else if (typeof rawEnabled?.enabled === "boolean") this.enabled = rawEnabled.enabled;
      const mapObj = items?.[kLedgers];
      let prunedRoot = false;
      if (mapObj && typeof mapObj === "object") {
        for (const [scopeKey, snap] of Object.entries(mapObj)) {
          if (KvGuardStorageAndUiHelper.isRootScopeKey(scopeKey)) {
            delete this.savedSnapshots[scopeKey];
            prunedRoot = true;
            continue;
          }
          if (!snap || typeof snap !== "object") continue;
          this.savedSnapshots[scopeKey] = this.savedSnapshots[scopeKey]
            ? KvGuardStorageAndUiHelper._mergeSnapshots(snap, this.savedSnapshots[scopeKey])
            : snap;
        }
      }
      if (prunedRoot) this._persistSnapshotsMap();
      const effTabId = opts.tabId !== undefined ? opts.tabId : this.tabId;
      const effScope = opts.chatScope !== undefined ? opts.chatScope : (this.chatScope || this.win?.location?.pathname || "");
      const armRes = KvGuardAutoArm.consumeFromMap(items?.[kPending], {
        tabId: effTabId,
        chatScope: effScope,
        nowMs: opts.nowMs !== undefined ? opts.nowMs : Date.now(),
      });
      if (armRes.changed && typeof this.storage.set === "function") {
        void this._writeStorage({ [kPending]: armRes.nextMap });
      }
      if (armRes.matched) {
        this.enabled = true;
        this.autoArmed = true;
        this.autoArmReason = String(armRes.matched.reason || "auto_arm");
      }
      this._syncToggleUi();
      if (armRes.matched && typeof this.onToggleChange === "function") this.onToggleChange(true);
      const out = { enabled: this.enabled, autoArmed: Boolean(armRes.matched), snapshots: this.savedSnapshots };
      if (typeof onLoaded === "function") onLoaded(out);
      return out;
    };
    return new Promise((resolve) => {
      try {
        const maybe = this.storage.get([kLedgers, kEnabled, kPending], (items) => resolve(applyItems(items || {})));
        if (maybe && typeof maybe.then === "function") {
          maybe.then((items) => resolve(applyItems(items || {}))).catch(() => resolve(applyItems({})));
        }
      } catch (_) {
        resolve(applyItems({}));
      }
    });
  }

  /** Updates and persists the sticky KV Guard: ON / PAUSED boolean in chrome.storage.local. */
  async setEnabled(nextEnabled, persist = true) {
    this.enabled = Boolean(nextEnabled);
    this._syncToggleUi();
    if (persist && this.storage && typeof this.storage.set === "function") {
      await this._writeStorage({ [KvGuardStorageAndUiHelper.STORAGE_KEY_KV_GUARD_ENABLED]: { enabled: this.enabled, updatedAt: Date.now() } });
    }
    if (typeof this.onToggleChange === "function") this.onToggleChange(this.enabled);
    return this.enabled;
  }

  /** Toggles KV Guard between ON and PAUSED in 1 click, persists to storage, and notifies HUD. */
  async toggleEnabled() {
    const next = await this.setEnabled(!this.enabled, true);
    this.onNotify?.(
      next ? "🛡️ Proof-of-KV-Possession stamping enabled (KV Guard: ON)." : "⏸ Proof-of-KV-Possession stamping paused (KV Guard: PAUSED).",
      false
    );
    return next;
  }

  /** Returns the cached persisted ledger snapshot for scopeKey, or null when absent. */
  getScopeSnapshot(scopeKey) {
    if (!scopeKey || KvGuardStorageAndUiHelper.isRootScopeKey(scopeKey)) return null;
    return this.savedSnapshots[scopeKey] || null;
  }

  /** Merges and persists scopeKey's ledger snapshot without clobbering sibling scopes or richer pads. */
  saveScopeSnapshot(scopeKey, snapshotObj) {
    if (!scopeKey || KvGuardStorageAndUiHelper.isRootScopeKey(scopeKey) || !snapshotObj || typeof snapshotObj !== "object") {
      return null;
    }
    const merged = KvGuardStorageAndUiHelper._mergeSnapshots(this.savedSnapshots[scopeKey] || null, { ...snapshotObj, updatedAt: Date.now() });
    this.savedSnapshots[scopeKey] = merged;
    this._pruneOldestScopes();
    this._persistSnapshotsMap();
    return merged;
  }

  /** Removes a scopeKey snapshot (such as promoted /app root) and writes updated map to storage. */
  deleteScopeSnapshot(scopeKey) {
    if (!scopeKey || !(scopeKey in this.savedSnapshots)) return false;
    delete this.savedSnapshots[scopeKey];
    this._persistSnapshotsMap();
    return true;
  }

  /** Mounts Shadow-DOM styles, Inspector Drawer KV Guard toggle, and crimson rescue banner. */
  mountUi({
    shadowRoot, toastHost, beforeEl = null, drawerHdrEl = null, drawerBeforeEl = null,
    railEl = null, railBeforeEl = null, onRescue = null, onIgnore = null, onDismiss = null,
  } = {}) {
    if (!shadowRoot || !toastHost || !this.doc || typeof this.doc.createElement !== "function") return this.els;
    if (!this._stylesMounted && typeof shadowRoot.appendChild === "function") {
      const styleEl = this.doc.createElement("style");
      styleEl.textContent = KvGuardStorageAndUiHelper.getStyles();
      shadowRoot.appendChild(styleEl);
      this._stylesMounted = true;
    }

    const resolvedDrawerHdr =
      drawerHdrEl || (typeof shadowRoot.getElementById === "function" ? shadowRoot.getElementById("gxDrawerHdrBar") : null);
    const hostBar =
      resolvedDrawerHdr || railEl || (typeof shadowRoot.getElementById === "function" ? shadowRoot.getElementById("gxRail") : null);
    if (hostBar && (!this.els.toggleBtn || this.els.toggleBtn.parentNode !== hostBar)) {
      const toggleBtn = this.doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "gx-btn";
      toggleBtn.id = "gxBtnKvGuardToggle";
      toggleBtn.addEventListener("click", () => { this.toggleEnabled().catch(() => {}); });
      const anchor = resolvedDrawerHdr
        ? drawerBeforeEl || (typeof shadowRoot.getElementById === "function" ? shadowRoot.getElementById("gxBtnRefreshBridge") : null)
        : railBeforeEl || (typeof shadowRoot.getElementById === "function" ? shadowRoot.getElementById("gxBtnToc") : null);
      if (anchor && anchor.parentNode === hostBar && typeof hostBar.insertBefore === "function") {
        hostBar.insertBefore(toggleBtn, anchor);
      } else if (typeof hostBar.appendChild === "function") {
        hostBar.appendChild(toggleBtn);
      }
      this.els.toggleBtn = toggleBtn;
    }

    const banner = this.doc.createElement("div");
    banner.className = "gemx-toast compacted-alert";
    banner.id = "gxCompactedToast";
    const msgSpan = this.doc.createElement("span");
    msgSpan.id = "gxCompactedMsg";
    msgSpan.textContent = "🚨 Server KV compaction detected.";

    const rescueBtn = this.doc.createElement("button");
    rescueBtn.className = "gx-btn danger";
    rescueBtn.id = "gxBtnCompactedRescue";
    rescueBtn.textContent = "🛟 Rescue & Handoff";
    rescueBtn.title = "Harvest intact browser DOM Turns 1..t-1 (quarantining Turn t) and stage a fresh chat";
    rescueBtn.addEventListener("click", () => onRescue?.());

    const ignoreBtn = this.doc.createElement("button");
    ignoreBtn.className = "gx-btn";
    ignoreBtn.id = "gxBtnIgnoreCompacted";
    ignoreBtn.textContent = "⏭ Ignore & Resume Turn";
    ignoreBtn.title = "Ignore this compaction alert for the current turn and resume the paused sprint turn";
    ignoreBtn.addEventListener("click", () => onIgnore?.(banner));

    const dismissBtn = this.doc.createElement("button");
    dismissBtn.className = "gx-btn";
    dismissBtn.id = "gxBtnDismissCompacted";
    dismissBtn.textContent = "✕";
    dismissBtn.addEventListener("click", () => onDismiss?.(banner));

    for (const el of [msgSpan, rescueBtn, ignoreBtn, dismissBtn]) banner.appendChild(el);
    if (beforeEl && beforeEl.parentNode === toastHost && typeof toastHost.insertBefore === "function") {
      toastHost.insertBefore(banner, beforeEl);
    } else {
      toastHost.appendChild(banner);
    }
    this.els = { banner, msgSpan, rescueBtn, ignoreBtn, dismissBtn, toggleBtn: this.els.toggleBtn };
    this._syncToggleUi();
    return this.els;
  }

  /** Renders compact Dual-Metric DOM tokens, turn gates, and KV state onto bandEl, plus syncs banner. */
  renderBadgeAndBanner(bandEl, ledger = null, lastSummary = {}, dismissedTurn = null) {
    if (!bandEl) { this._syncCompactedBanner(ledger, lastSummary, dismissedTurn); return; }
    if (!ledger) return;
    const { band, effectiveContextTokens, compactedDetected, compactedAtTurn, turnCount } = ledger;
    const tokLbl = GemxConfig.formatCompactTokens(effectiveContextTokens);
    if (!this.enabled) {
      bandEl.className = `gemx-band ${band} kv-paused`;
      bandEl.textContent = `⏸ ${tokLbl} · KV PAUSED`;
      return;
    }
    const vt = ledger.kvVerifiedTurn || lastSummary.verifiedTurn || null;
    const proofMissingNewer = Boolean(lastSummary.proofMissingAtTurn && (!vt || lastSummary.proofMissingAtTurn > vt));
    const kvState = proofMissingNewer ? "UNVERIFIED" : ledger.kvVerifiedState || lastSummary.kvVerifiedState || "UNVERIFIED";
    const isVerified = Boolean(kvState === "VERIFIED" && vt);
    const turnAmber = GemxConfig.CONTEXT.TURN_AMBER_THRESHOLD || 20;
    const turnRed = GemxConfig.CONTEXT.TURN_RED_THRESHOLD || 24;

    if (compactedDetected || kvState === "COMPACTED") {
      bandEl.className = "gemx-band RED kv-compacted-flash";
      bandEl.textContent = `🔴 COMPACTED @ T${compactedAtTurn || lastSummary.compactedAtTurn || turnCount || 1}! (${tokLbl})`;
    } else if (turnCount === 0) {
      bandEl.className = `gemx-band ${band}`;
      bandEl.textContent = `🟢 ${tokLbl} tok`;
    } else if (turnCount >= turnRed || ledger.turnRedGateReached) {
      bandEl.className = "gemx-band RED kv-turn-red";
      bandEl.textContent = `🔴 ${tokLbl} · T${turnCount}/${turnRed} TURN LIMIT · ${isVerified ? `KV OK T${vt}` : "KV UNVERIFIED"}`;
    } else if (turnCount >= turnAmber || ledger.turnAmberGateReached) {
      const effBand = band === "RED" ? "RED" : "YELLOW";
      const kvTail = isVerified ? `KV OK T${vt} · TURN ${turnCount} AMBER` : "KV UNVERIFIED · HIGH TURN RISK";
      bandEl.className = `gemx-band ${effBand} kv-amber`;
      bandEl.textContent = `${effBand === "RED" ? "🔴" : "🟡"} ${tokLbl} · ${kvTail}`;
    } else if (isVerified) {
      bandEl.className = `gemx-band ${band} kv-ok`;
      bandEl.textContent = `🟢 ${tokLbl} · KV OK T${vt}`;
    } else {
      bandEl.className = `gemx-band ${band} kv-amber`;
      bandEl.textContent = `🟡 ${tokLbl} · ${kvState === "HIGH_TURN_RISK" || turnCount >= 10 ? "KV UNVERIFIED · HIGH TURN RISK" : "KV UNVERIFIED"}`;
    }
  }

  _syncCompactedBanner(ledger = null, lastSummary = {}, dismissedTurn = null) {
    if (!this.els?.banner || !this.els?.msgSpan) return;
    if (!this.enabled) { this.els.banner.classList.remove("visible"); return; }
    const isCompacted = Boolean(ledger?.compactedDetected || lastSummary.compacted);
    const atTurn = ledger?.compactedAtTurn || lastSummary.compactedAtTurn || 1;
    const haltTurn = Math.max(Number(atTurn) || 1, Number(lastSummary.latestCompactedTurn) || 0);
    if (!isCompacted || dismissedTurn === haltTurn) { this.els.banner.classList.remove("visible"); return; }
    const detail = ledger?.evictedSummary || lastSummary.evictedSummary || "Early Context Evicted";
    this.els.msgSpan.textContent = `🚨 COMPACTED @ Turn #${atTurn} (${detail}) — Turns 1..${Math.max(1, atTurn - 1)} intact in DOM`;
    this.els.banner.classList.add("visible");
  }

  _syncToggleUi() {
    const btn = this.els.toggleBtn;
    if (!btn) return;
    btn.textContent = KvGuardStorageAndUiHelper.formatToggleLabel(this.enabled);
    btn.title = this.enabled
      ? "KV Guard active: outbound WMC-KV pad/pin stamping & compaction verification are ON (click to pause)"
      : "KV Guard paused: outbound WMC-KV pad/pin stamping & compaction verification are PAUSED (click to enable)";
    btn.classList?.toggle?.("gx-kv-guard-on", Boolean(this.enabled));
    btn.classList?.toggle?.("gx-kv-guard-paused", !this.enabled);
    btn.className = `gx-btn ${this.enabled ? "gx-kv-guard-on" : "gx-kv-guard-paused"}`;
    btn.setAttribute?.("aria-pressed", this.enabled ? "true" : "false");
  }

  static _mergeSnapshots(older, newer) {
    if (!older || typeof older !== "object") return { ...newer };
    if (!newer || typeof newer !== "object") return { ...older };
    const turn1Pad = newer.turn1Pad ? newer.turn1Pad : newer.explicitTurn1Prune === true ? null : older.turn1Pad || null;
    const ignoredCompactionTurn = Math.max(Number(older.ignoredCompactionTurn) || 0, Number(newer.ignoredCompactionTurn) || 0);
    return {
      ...older, ...newer, turn1Pad,
      ...(ignoredCompactionTurn > 0 ? { ignoredCompactionTurn } : {}),
      turnPins: { ...(older.turnPins || {}), ...(newer.turnPins || {}) },
      challengedTurnPins: Array.from(new Set([...(older.challengedTurnPins || []), ...(newer.challengedTurnPins || [])])),
      maxKnownTurn: Math.max(Number(older.maxKnownTurn) || 0, Number(newer.maxKnownTurn) || 0),
      maxFilePadNumber: Math.max(Number(older.maxFilePadNumber) || 0, Number(newer.maxFilePadNumber) || 0),
    };
  }

  _pruneOldestScopes() {
    const keys = Object.keys(this.savedSnapshots);
    if (keys.length <= KvGuardStorageAndUiHelper.MAX_PERSISTED_SCOPES) return;
    keys
      .sort((a, b) => (Number(this.savedSnapshots[a]?.updatedAt) || 0) - (Number(this.savedSnapshots[b]?.updatedAt) || 0))
      .slice(0, keys.length - KvGuardStorageAndUiHelper.MAX_PERSISTED_SCOPES)
      .forEach((k) => delete this.savedSnapshots[k]);
  }

  _persistSnapshotsMap() {
    if (!this.storage || typeof this.storage.set !== "function") return;
    const cleanMap = {};
    for (const [k, v] of Object.entries(this.savedSnapshots)) {
      if (!KvGuardStorageAndUiHelper.isRootScopeKey(k)) cleanMap[k] = v;
    }
    this.savedSnapshots = cleanMap;
    void this._writeStorage({ [KvGuardStorageAndUiHelper.STORAGE_KEY_KV_LEDGERS]: cleanMap });
  }

  _writeStorage(patchObj) {
    return new Promise((resolve) => {
      try {
        const maybe = this.storage.set(patchObj, () => resolve());
        if (maybe && typeof maybe.then === "function") maybe.then(() => resolve()).catch(() => resolve());
      } catch (_) { resolve(); }
    });
  }
}
