/** Detects Quick-Seed / Mission Control handoffs and manages short-TTL KV Guard auto-arm tokens. */
export class KvGuardAutoArm {
  static STORAGE_KEY_PENDING = "wmcGemxKvAutoArmPending_v1";
  static DEFAULT_TTL_MS = 180000;
  static MAX_PENDING_ENTRIES = 32;
  static MC_FILE_RE = /(?:^|\/)(?:mc_[a-z0-9_.-]+|mission[_-]?control[a-z0-9_.-]*)\.(?:md|txt|json)$/i;
  static MC_LABEL_RE = /\bmission\s+control\b|\bmc_\d{6,}/i;

  /** Normalizes a Gemini pathname or URL into a query-free scope key. */
  static normalizeScope(rawScope = "") {
    const clean = String(rawScope || "").trim();
    if (!clean) return "";
    const withoutOrigin = clean.replace(/^https?:\/\/[^/]+/i, "");
    return withoutOrigin.split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
  }

  /** Returns true when a Quick-Seed or Mission Control handoff payload should auto-arm KV Guard. */
  static shouldAutoArm(payload = {}) {
    if (!payload || typeof payload !== "object") return false;
    if (payload.autoArmKvGuard === false || payload.auto_arm_kv_guard === false) return false;
    if (payload.autoArmKvGuard === true || payload.auto_arm_kv_guard === true) return true;
    if (
      payload.presetId || payload.preset_id || payload.seedMode || payload.seed_mode ||
      payload.source === "quick_seed" || payload.preset?.id
    ) {
      return true;
    }
    const packName = String(payload.packName || payload.pack_name || "").trim();
    if (packName && (/^mc_/i.test(packName) || KvGuardAutoArm.MC_LABEL_RE.test(packName))) return true;
    const titleOrHead = `${payload.title || ""}\n${String(payload.prompt || "").slice(0, 600)}`;
    if (KvGuardAutoArm.MC_LABEL_RE.test(titleOrHead)) return true;
    const fileLists = [payload.files, payload.resolvedFiles, payload.resolved_files, payload.fileSpecs, payload.file_specs];
    for (const list of fileLists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const name = typeof item === "string" ? item : String(item?.rel_path || item?.path || item?.name || "");
        if (name && (KvGuardAutoArm.MC_FILE_RE.test(name) || KvGuardAutoArm.MC_LABEL_RE.test(name))) return true;
      }
    }
    return false;
  }

  /** Prunes expired or malformed pending entries and caps map size by recency. */
  static pruneExpired(rawMap = {}, nowMs = Date.now()) {
    if (!rawMap || typeof rawMap !== "object") return {};
    const valid = [];
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key || !entry || typeof entry !== "object") continue;
      const expiresAt = Number(entry.expiresAt) || 0;
      if (expiresAt > nowMs) valid.push([key, entry]);
    }
    valid.sort((a, b) => (Number(a[1].armedAt) || 0) - (Number(b[1].armedAt) || 0));
    const kept = valid.length > KvGuardAutoArm.MAX_PENDING_ENTRIES
      ? valid.slice(valid.length - KvGuardAutoArm.MAX_PENDING_ENTRIES)
      : valid;
    const out = {};
    for (const [k, v] of kept) out[k] = v;
    return out;
  }

  /** Matches and consumes a pending arm entry from an in-memory map for tabId or chatScope. */
  static consumeFromMap(rawMap = {}, { tabId = null, chatScope = "", nowMs = Date.now() } = {}) {
    const pruned = KvGuardAutoArm.pruneExpired(rawMap, nowMs);
    const keysToTry = [];
    const numTab = Number(tabId);
    if (tabId !== null && tabId !== undefined && Number.isFinite(numTab) && numTab > 0) {
      keysToTry.push(`tab:${Math.floor(numTab)}`);
    }
    const normScope = KvGuardAutoArm.normalizeScope(chatScope);
    if (normScope) keysToTry.push(`scope:${normScope}`);

    let matchedKey = null;
    for (const key of keysToTry) {
      if (key in pruned) {
        matchedKey = key;
        break;
      }
    }
    if (!matchedKey) {
      return { matched: null, nextMap: pruned, changed: Object.keys(pruned).length !== Object.keys(rawMap || {}).length };
    }
    const matched = { key: matchedKey, ...pruned[matchedKey] };
    const armId = matched.armId || null;
    const nextMap = {};
    for (const [k, v] of Object.entries(pruned)) {
      if (k === matchedKey) continue;
      if (armId && v?.armId === armId) continue;
      nextMap[k] = v;
    }
    return { matched, nextMap, changed: true };
  }

  /** Persists a short-TTL pending KV Guard auto-arm entry for a target tabId and/or chatScope. */
  static async armPendingTab(
    storage = globalThis.chrome?.storage?.local || null,
    { tabId = null, chatScope = "", reason = "auto_arm", ttlMs = KvGuardAutoArm.DEFAULT_TTL_MS, nowMs = Date.now() } = {}
  ) {
    if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function") return null;
    const keys = [];
    const numTab = Number(tabId);
    if (tabId !== null && tabId !== undefined && Number.isFinite(numTab) && numTab > 0) {
      keys.push(`tab:${Math.floor(numTab)}`);
    }
    const normScope = KvGuardAutoArm.normalizeScope(chatScope);
    if (normScope) keys.push(`scope:${normScope}`);
    if (keys.length === 0) return null;

    const effTtl = Math.max(1000, Number(ttlMs) || KvGuardAutoArm.DEFAULT_TTL_MS);
    const armId = `arm_${nowMs}_${Math.random().toString(16).slice(2, 8)}`;
    const record = { armId, reason: String(reason || "auto_arm"), armedAt: nowMs, expiresAt: nowMs + effTtl };
    const current = await KvGuardAutoArm._readMap(storage);
    const nextMap = KvGuardAutoArm.pruneExpired(current, nowMs);
    for (const k of keys) nextMap[k] = { ...record };
    await KvGuardAutoArm._writeMap(storage, nextMap);
    return { armId, keys, ...record };
  }

  /** Reads and consumes any matching pending KV Guard auto-arm entry from chrome.storage.local. */
  static async consumePendingTab(
    storage = globalThis.chrome?.storage?.local || null,
    { tabId = null, chatScope = "", nowMs = Date.now() } = {}
  ) {
    if (!storage || typeof storage.get !== "function") return null;
    const current = await KvGuardAutoArm._readMap(storage);
    const { matched, nextMap, changed } = KvGuardAutoArm.consumeFromMap(current, { tabId, chatScope, nowMs });
    if (changed && typeof storage.set === "function") {
      await KvGuardAutoArm._writeMap(storage, nextMap);
    }
    return matched;
  }

  static _readMap(storage) {
    const key = KvGuardAutoArm.STORAGE_KEY_PENDING;
    return new Promise((resolve) => {
      let settled = false;
      const done = (items) => {
        if (settled) return;
        settled = true;
        resolve(items && typeof items[key] === "object" && items[key] ? items[key] : {});
      };
      try {
        const maybe = storage.get([key], (items) => done(items || {}));
        if (maybe && typeof maybe.then === "function") maybe.then((items) => done(items || {})).catch(() => done({}));
      } catch (_) {
        done({});
      }
    });
  }

  static _writeMap(storage, mapObj) {
    const key = KvGuardAutoArm.STORAGE_KEY_PENDING;
    return new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      try {
        const maybe = storage.set({ [key]: mapObj }, () => done());
        if (maybe && typeof maybe.then === "function") maybe.then(() => done()).catch(() => done());
      } catch (_) {
        done();
      }
    });
  }
}
