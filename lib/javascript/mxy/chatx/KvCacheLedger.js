/**
 * Pure, deterministic KV-cache token calculator, duplicate-basename disambiguator,
 * # METACLAW bundle/pack constituent expander, and file freshness/eviction ledger.
 */

import { GemxConfig } from "./GemxConfig.js";
import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";

const END = String.fromCharCode(36);
const ELLIPSIS_CHIP_RE = new RegExp(
  "^([A-Za-z0-9_.-]{4,}?)(?:\\u2026|\\.{3})(\\.[A-Za-z0-9.]+)?" + END
);

const AUDIO_TOKENS_PER_SEC = 32;
const COMPRESSED_AUDIO_BYTES_PER_TOKEN = 128;
const WAV_FALLBACK_BYTES_PER_TOKEN = 1000;
const IMAGE_DEFAULT_TILE_TOKENS = 1032;
const COMPRESSED_AUDIO_EXT_RE = /\.(?:m4a|mp3|aac|ogg|opus|flac)$/i;
const ALL_AUDIO_EXT_RE = /\.(?:m4a|mp3|wav|aac|ogg|opus|flac)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const AUDIO_SPAN_RE = /_(\d{1,3})h(\d{2})m(\d{2})s_to_(\d{1,3})h(\d{2})m(\d{2})s/i;

/** Appends item onto map.get(key) without duplicates when key is non-empty. */
function pushMapArray(map, key, item) {
  if (!key) return;
  let arr = map.get(key);
  if (!arr) {
    arr = [];
    map.set(key, arr);
  }
  if (!arr.includes(item)) arr.push(item);
}

/** Computes retained KV-cache context tokens, constituent file staleness, and base hashes. */
export class KvCacheLedger {
  static FILE_STATUS = Object.freeze({
    ACTIVE: "ACTIVE",
    NEAR_HORIZON: "NEAR_HORIZON",
    COMPACTED: "COMPACTED",
    STALE_ON_DISK: "STALE_ON_DISK",
  });
  static _parseAudioSpanSec(nameOrPath = "") {
    const m = String(nameOrPath || "").match(AUDIO_SPAN_RE);
    if (!m) return null;
    const startSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const endSec = Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6]);
    const delta = endSec - startSec;
    return delta > 0 ? delta : null;
  }

  /** Estimates Gemini tokens for audio (32 tok/s), images (tile cap), or text bytes. */
  static estimateAttachmentTokens(bytes = 0, nameOrPath = "", opts = null) {
    const size = Math.max(0, Number(bytes) || 0);
    const name = String(nameOrPath || "").trim();
    if (ALL_AUDIO_EXT_RE.test(name)) {
      const rawDur = opts && typeof opts === "object" ? (opts.duration_sec ?? opts.durationSec) : null;
      if (rawDur !== null && rawDur !== undefined && rawDur !== "" && Number.isFinite(Number(rawDur)) && Number(rawDur) > 0) {
        return Math.ceil(Number(rawDur) * AUDIO_TOKENS_PER_SEC);
      }
      const spanSec = KvCacheLedger._parseAudioSpanSec(name);
      if (spanSec !== null) return Math.ceil(spanSec * AUDIO_TOKENS_PER_SEC);
      if (COMPRESSED_AUDIO_EXT_RE.test(name)) {
        return size > 0 ? Math.ceil(size / COMPRESSED_AUDIO_BYTES_PER_TOKEN) : 0;
      }
      return size > 0 ? Math.ceil(size / WAV_FALLBACK_BYTES_PER_TOKEN) : 0;
    }
    if (IMAGE_EXT_RE.test(name)) {
      const explicitTile = opts && typeof opts === "object" ? Number(opts.imageTileTokens) : NaN;
      return Number.isFinite(explicitTile) && explicitTile > 0
        ? Math.ceil(explicitTile)
        : IMAGE_DEFAULT_TILE_TOKENS;
    }
    return GemxConfig.estimateTokensForBytes(size, name);
  }

  /** Parses a path or manifest entry into full-file vs #Symbol / #Lx-Ly slice metadata. */
  static parseSliceSpec(entryOrSpec = null) {
    if (typeof entryOrSpec === "string") {
      const clean = KvCacheLedger._normalizeRelPathKey(entryOrSpec);
      const hashIdx = clean.indexOf("#");
      if (hashIdx === -1) {
        return { relPath: clean, sliceSelector: "", sliceKind: null, sliceKey: null, isSlice: false };
      }
      const relPath = clean.slice(0, hashIdx).trim();
      const sel = clean.slice(hashIdx + 1).trim() || "*";
      const isLineRange = /^L?\d+(?:\s*-\s*L?\d+)?$/i.test(sel);
      return {
        relPath,
        sliceSelector: sel,
        sliceKind: isLineRange ? "line_range" : "symbol",
        sliceKey: relPath ? `${relPath}#${sel}` : null,
        isSlice: true,
      };
    }
    if (!entryOrSpec || typeof entryOrSpec !== "object") {
      return { relPath: "", sliceSelector: "", sliceKind: null, sliceKey: null, isSlice: false };
    }
    const rawRel = String(entryOrSpec.rel_path || entryOrSpec.relPath || "").trim();
    const rawReq = String(entryOrSpec.requested_spec || entryOrSpec.requestedSpec || "").trim();
    const fromReq = rawReq.includes("#") ? KvCacheLedger.parseSliceSpec(rawReq) : null;
    const fromRel = rawRel.includes("#") ? KvCacheLedger.parseSliceSpec(rawRel) : null;
    const relPath = KvCacheLedger._normalizeRelPathKey(
      (fromRel && fromRel.relPath) || rawRel || (fromReq && fromReq.relPath) || ""
    );
    const explicitRange = entryOrSpec.line_range || entryOrSpec.lineRange || null;
    const rangeSel = Array.isArray(explicitRange) && explicitRange.length >= 2
      ? `L${explicitRange[0]}-L${explicitRange[1]}`
      : typeof explicitRange === "string"
      ? explicitRange.trim()
      : "";
    const symSel = String(entryOrSpec.symbol || entryOrSpec.section || "").trim();
    const sel = (fromReq && fromReq.sliceSelector) || (fromRel && fromRel.sliceSelector) || rangeSel || symSel;
    const isSlice = Boolean(
      entryOrSpec.is_slice || entryOrSpec.isSlice || fromReq || fromRel || rangeSel || symSel
    );
    if (!isSlice) {
      return { relPath, sliceSelector: "", sliceKind: null, sliceKey: null, isSlice: false };
    }
    const effSel = sel || "*";
    const isLineRange = Boolean(rangeSel) || /^L?\d+(?:\s*-\s*L?\d+)?$/i.test(effSel);
    return {
      relPath,
      sliceSelector: effSel,
      sliceKind: isLineRange ? "line_range" : "symbol",
      sliceKey: relPath ? `${relPath}#${effSel}` : null,
      isSlice: true,
    };
  }

  /** Indexes workspace file metadata by relative path, SHA-256 prefix, basename, and stem. */
  static indexWorkspaceFiles(workspaceFiles = []) {
    const byRel = new Map(), byRelLower = new Map(), byShaList = new Map();
    const byNameList = new Map(), byStemList = new Map(), externalByNameList = new Map();
    const allEntries = [], externalEntries = [];

    for (const entry of workspaceFiles || []) {
      if (!entry || !entry.name) continue;
      const rawLower = String(entry.name || "").toLowerCase();
      const safeLower = GeminiPageRuntime.toSafeUploadName(entry.name || entry.rel_path || "").toLowerCase();
      const stem = GeminiPageRuntime.extractUploadStem(safeLower);
      if (entry.external_only || !entry.rel_path) {
        externalEntries.push(entry);
        pushMapArray(externalByNameList, rawLower, entry);
        pushMapArray(externalByNameList, safeLower, entry);
        pushMapArray(externalByNameList, stem, entry);
        continue;
      }
      allEntries.push(entry);
      byRel.set(entry.rel_path, entry);
      byRelLower.set(String(entry.rel_path).toLowerCase(), entry);
      if (entry.sha256_12) pushMapArray(byShaList, String(entry.sha256_12).toLowerCase(), entry);
      pushMapArray(byNameList, rawLower, entry);
      pushMapArray(byNameList, safeLower, entry);
      pushMapArray(byStemList, stem, entry);
    }
    return { byRel, byRelLower, byShaList, byNameList, byStemList, allEntries, externalByNameList, externalEntries };
  }

  static _extractEllipsisSpec(rawChipName = "") {
    const m = String(rawChipName || "").trim().match(ELLIPSIS_CHIP_RE);
    return m ? { prefixLower: m[1].toLowerCase(), extLower: m[2] ? m[2].toLowerCase() : "" } : null;
  }

  static _matchesEllipsisSpec(nameOrSafe, ellipsisSpec) {
    if (!nameOrSafe || !ellipsisSpec) return false;
    const low = String(nameOrSafe).toLowerCase();
    if (!low.startsWith(ellipsisSpec.prefixLower)) return false;
    return !ellipsisSpec.extLower || low.endsWith(ellipsisSpec.extLower) || low.endsWith(`${ellipsisSpec.extLower}.txt`);
  }

  static _normalizeUploadStore(uploadedRegistryInput) {
    if (!uploadedRegistryInput) {
      return { uploadEvents: [], legacyMap: new Map(), appliedShaByRel: new Map() };
    }
    if (uploadedRegistryInput instanceof Map) {
      if (Array.isArray(uploadedRegistryInput.uploadEvents)) {
        const events = uploadedRegistryInput.uploadEvents;
        const applied = uploadedRegistryInput.appliedShaByRel instanceof Map ? uploadedRegistryInput.appliedShaByRel : new Map();
        return { uploadEvents: events, legacyMap: events.length === 0 ? uploadedRegistryInput : new Map(), appliedShaByRel: applied };
      }
      return { uploadEvents: [], legacyMap: uploadedRegistryInput, appliedShaByRel: new Map() };
    }
    if (Array.isArray(uploadedRegistryInput.uploadEvents)) {
      return {
        uploadEvents: uploadedRegistryInput.uploadEvents,
        legacyMap: new Map(),
        appliedShaByRel: new Map(Object.entries(uploadedRegistryInput.appliedShaByRel || {})),
      };
    }
    return { uploadEvents: [], legacyMap: new Map(Object.entries(uploadedRegistryInput || {})), appliedShaByRel: new Map() };
  }

  static _doesEventMatchChip(ev, rawLow, safeLow, stemLow, ellipsisSpec) {
    if (!ev) return false;
    const cands = [ev.uploadName, ev.safeName, ev.name, ev.origSafeName].filter(Boolean).map((s) => String(s).toLowerCase());
    for (const c of cands) {
      if (c === rawLow || c === safeLow || GeminiPageRuntime.extractUploadStem(c) === stemLow) return true;
      if (ellipsisSpec && KvCacheLedger._matchesEllipsisSpec(c, ellipsisSpec)) return true;
    }
    return false;
  }

  static _resolveDisambiguatedChipRel(rawChip, wsIndex) {
    const clean = String(rawChip || "").trim();
    if (!clean.includes("__")) return null;
    const ellipsisSpec = KvCacheLedger._extractEllipsisSpec(clean);
    if (ellipsisSpec) {
      const relPrefix = ellipsisSpec.prefixLower.replace(/__/g, "/");
      const matches = wsIndex.allEntries.filter((e) => {
        const relLow = String(e.rel_path || "").toLowerCase();
        if (!relLow.startsWith(relPrefix)) return false;
        return !ellipsisSpec.extLower || relLow.endsWith(ellipsisSpec.extLower) || `${relLow}.txt`.endsWith(ellipsisSpec.extLower);
      });
      return matches.length === 1 ? matches[0] : null;
    }
    const candidateRel = clean.replace(/__/g, "/").toLowerCase();
    if (wsIndex.byRelLower.has(candidateRel)) return wsIndex.byRelLower.get(candidateRel);
    if (candidateRel.endsWith(".txt") && wsIndex.byRelLower.has(candidateRel.slice(0, -4))) {
      return wsIndex.byRelLower.get(candidateRel.slice(0, -4));
    }
    return null;
  }

  static _lookupRegistryHit(raw, low, safe, stem, ellipsisSpec, store, claimedKeys, consumedEventIndices) {
    for (let idx = 0; idx < store.uploadEvents.length; idx++) {
      if (consumedEventIndices && consumedEventIndices.has(idx)) continue;
      const ev = store.uploadEvents[idx];
      if (KvCacheLedger._doesEventMatchChip(ev, low, safe, stem, ellipsisSpec)) {
        if (consumedEventIndices) consumedEventIndices.add(idx);
        return ev;
      }
    }
    if (store.legacyMap.size === 0) return null;
    const direct = store.legacyMap.get(raw) || store.legacyMap.get(low) || store.legacyMap.get(safe) || null;
    if (direct || !ellipsisSpec) return direct;
    const regUnique = [], seenReg = new Set();
    for (const rec of store.legacyMap.values()) {
      if (!rec || !rec.name) continue;
      const rKey = (rec.rel_path || rec.name).toLowerCase();
      if (seenReg.has(rKey)) continue;
      seenReg.add(rKey);
      if (KvCacheLedger._matchesEllipsisSpec(rec.name, ellipsisSpec) || KvCacheLedger._matchesEllipsisSpec(rec.safeName, ellipsisSpec)) {
        regUnique.push(rec);
      }
    }
    regUnique.sort((a, b) => String(a.name).length - String(b.name).length);
    return regUnique.find((r) => !claimedKeys || !claimedKeys.has((r.rel_path || r.name).toLowerCase())) || regUnique[0] || null;
  }

  static _lookupDiskOrExternalHit(raw, low, safe, stem, ellipsisSpec, regHit, wsIndex, claimedKeys) {
    let diskHit = null, isAmbiguous = false, ambiguousCandidates = [], isExternalPack = false;
    const nameCandidates = wsIndex.byNameList.get(low) || wsIndex.byNameList.get(safe) || wsIndex.byStemList.get(stem) || [];

    if (regHit && regHit.rel_path) {
      const baseRel = KvCacheLedger.parseSliceSpec(regHit.rel_path).relPath || regHit.rel_path;
      diskHit = wsIndex.byRel.get(baseRel) || wsIndex.byRelLower.get(String(baseRel).toLowerCase()) || null;
    } else if (regHit && regHit.sha256_12) {
      const shaLow = String(regHit.sha256_12).toLowerCase();
      const pool = nameCandidates.length > 0 ? nameCandidates : wsIndex.byShaList.get(shaLow) || [];
      const shaMatches = pool.filter((c) => String(c.sha256_12 || "").toLowerCase() === shaLow);
      if (shaMatches.length === 1) diskHit = shaMatches[0];
      else if (shaMatches.length > 1) { isAmbiguous = true; ambiguousCandidates = shaMatches.map((c) => c.rel_path); }
    }
    if (!regHit && !diskHit) diskHit = KvCacheLedger._resolveDisambiguatedChipRel(raw, wsIndex);
    if (!regHit && !diskHit) {
      if (nameCandidates.length === 1) diskHit = nameCandidates[0];
      else if (nameCandidates.length > 1) { isAmbiguous = true; ambiguousCandidates = nameCandidates.map((c) => c.rel_path); }
      else if (ellipsisSpec) {
        const diskMatches = (wsIndex.allEntries || [])
          .filter((entry) => {
            const rawName = entry.name || entry.rel_path.split("/").pop() || "";
            const safeName = GeminiPageRuntime.toSafeUploadName(rawName);
            return KvCacheLedger._matchesEllipsisSpec(rawName, ellipsisSpec) || KvCacheLedger._matchesEllipsisSpec(safeName, ellipsisSpec);
          })
          .sort((a, b) => String(a.name || "").length - String(b.name || "").length || String(a.rel_path).localeCompare(String(b.rel_path)));
        diskHit = diskMatches.find((d) => !claimedKeys || !claimedKeys.has(String(d.rel_path).toLowerCase())) || diskMatches[0] || null;
      }
    }
    if (!regHit && !diskHit && !isAmbiguous) {
      const extDirect = wsIndex.externalByNameList.get(low) || wsIndex.externalByNameList.get(safe) || wsIndex.externalByNameList.get(stem) || [];
      if (extDirect.length >= 1) { diskHit = extDirect[0]; isExternalPack = true; }
      else if (ellipsisSpec && wsIndex.externalEntries.length > 0) {
        const extMatches = wsIndex.externalEntries.filter((entry) => {
          const safeName = GeminiPageRuntime.toSafeUploadName(entry.name || "");
          return KvCacheLedger._matchesEllipsisSpec(entry.name || "", ellipsisSpec) || KvCacheLedger._matchesEllipsisSpec(safeName, ellipsisSpec);
        });
        if (extMatches.length >= 1) { diskHit = extMatches[0]; isExternalPack = true; }
      }
    }
    return { diskHit, isAmbiguous, ambiguousCandidates, isExternalPack };
  }

  /** Resolves an attachment chip against FIFO upload records, __ disambiguation, and workspace files. */
  static matchChipToFileMeta(
    chipInput,
    wsIndex,
    uploadedRegistryInput = new Map(),
    claimedKeys = null,
    consumedEventIndices = null
  ) {
    const isObj = typeof chipInput === "object" && chipInput !== null;
    const raw = isObj ? String(chipInput.name || "").trim() : String(chipInput || "").trim();
    const approxBytes = isObj ? Math.max(0, Number(chipInput.approxBytes) || 0) : 0;
    const low = raw.toLowerCase();
    const safe = GeminiPageRuntime.toSafeUploadName(raw).toLowerCase();
    const stem = GeminiPageRuntime.extractUploadStem(safe);
    const ellipsisSpec = KvCacheLedger._extractEllipsisSpec(raw);
    const store = KvCacheLedger._normalizeUploadStore(uploadedRegistryInput);

    const regHit = KvCacheLedger._lookupRegistryHit(raw, low, safe, stem, ellipsisSpec, store, claimedKeys, consumedEventIndices);
    const { diskHit, isAmbiguous, ambiguousCandidates, isExternalPack } = KvCacheLedger._lookupDiskOrExternalHit(
      raw, low, safe, stem, ellipsisSpec, regHit, wsIndex, claimedKeys
    );

    const resolvedRel = isExternalPack ? null : (regHit && regHit.rel_path) || (diskHit && diskHit.rel_path) || null;
    const resolvedChipName = (diskHit && diskHit.name) || (regHit && regHit.name) || raw;
    if (claimedKeys && resolvedRel) claimedKeys.add(resolvedRel.toLowerCase());

    const bytes =
      (regHit && Number.isFinite(regHit.bytes) && regHit.bytes > 0 ? regHit.bytes : null) ??
      (diskHit && Number.isFinite(diskHit.bytes) ? diskHit.bytes : null) ??
      approxBytes;
    const rawDur =
      (regHit && (regHit.duration_sec ?? regHit.durationSec)) ??
      (diskHit && (diskHit.duration_sec ?? diskHit.durationSec)) ??
      (isObj ? (chipInput.duration_sec ?? chipInput.durationSec) : null);
    const durationSec =
      rawDur !== null && rawDur !== undefined && rawDur !== "" && Number.isFinite(Number(rawDur)) && Number(rawDur) > 0
        ? Number(rawDur)
        : null;
    const rawManifestEntries =
      (regHit && Array.isArray(regHit.manifestEntries) && regHit.manifestEntries) ||
      (diskHit && Array.isArray(diskHit.manifest_files) && diskHit.manifest_files) ||
      null;
    const manifestFileHashes =
      (regHit && regHit.manifestFileHashes) ||
      (rawManifestEntries ? Object.fromEntries(rawManifestEntries.map((m) => [m.rel_path, m.sha256_12])) : null);

    return {
      chipName: resolvedChipName,
      relPath: resolvedRel,
      isAmbiguous: Boolean(isAmbiguous && !resolvedRel),
      ambiguousCandidates,
      isExternalPack,
      bytes,
      ...(durationSec !== null ? { durationSec, duration_sec: durationSec } : {}),
      estTokens: KvCacheLedger.estimateAttachmentTokens(bytes, resolvedRel || resolvedChipName, { durationSec }),
      uploadedSha12: (regHit && regHit.sha256_12) || (diskHit && diskHit.sha256_12) || null,
      liveDiskSha12: diskHit ? diskHit.sha256_12 : null,
      uploadedMtime: (regHit && regHit.mtime) || null,
      liveDiskMtime: diskHit ? diskHit.mtime : null,
      manifestEntries: rawManifestEntries,
      manifestFileHashes,
    };
  }

  static _normalizeRelPathKey(rawPath = "") {
    return String(rawPath || "").trim().replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  }

  static _hydrateConstituentFiles(rawManifestEntries, parentStatus, wsIndex, appliedByRelLower = null) {
    if (!Array.isArray(rawManifestEntries) || rawManifestEntries.length === 0) return [];
    return rawManifestEntries.map((item) => {
      const parsed = KvCacheLedger.parseSliceSpec(item);
      const relPath = parsed.relPath || KvCacheLedger._normalizeRelPathKey(item.rel_path) || item.rel_path;
      const relLow = String(relPath || "").toLowerCase();
      const wsEntry = wsIndex.byRel.get(relPath) || wsIndex.byRelLower.get(relLow) || null;
      const appliedSha12 = !parsed.isSlice && appliedByRelLower ? appliedByRelLower.get(relLow) || null : null;
      const rawUploadedSha12 = item.sha256_12 ? String(item.sha256_12).toLowerCase() : null;
      const uploadedSha12 = appliedSha12 || rawUploadedSha12;
      const liveDiskSha12 = (wsEntry && wsEntry.sha256_12) || item.live_disk_sha12 || null;

      let status = KvCacheLedger.FILE_STATUS.ACTIVE;
      if (parentStatus === KvCacheLedger.FILE_STATUS.COMPACTED) status = KvCacheLedger.FILE_STATUS.COMPACTED;
      else if (uploadedSha12 && liveDiskSha12 && uploadedSha12 !== liveDiskSha12) status = KvCacheLedger.FILE_STATUS.STALE_ON_DISK;
      else if (parentStatus === KvCacheLedger.FILE_STATUS.NEAR_HORIZON) status = KvCacheLedger.FILE_STATUS.NEAR_HORIZON;

      const bytes = Number(item.bytes) || 0;
      const durationSec = item.duration_sec ?? item.durationSec ?? null;
      return {
        relPath,
        isSlice: parsed.isSlice,
        sliceSelector: parsed.sliceSelector || null,
        sliceKind: parsed.sliceKind,
        sliceKey: parsed.sliceKey,
        lines: Number(item.lines) || 0,
        bytes,
        estTokens: KvCacheLedger.estimateAttachmentTokens(bytes, relPath, { durationSec }),
        uploadedSha12,
        liveDiskSha12,
        status,
        needsReattach: status === KvCacheLedger.FILE_STATUS.COMPACTED || status === KvCacheLedger.FILE_STATUS.STALE_ON_DISK,
      };
    });
  }

  static _collectAppliedAndLatestEvents(fileEvents, normStore) {
    const appliedByRelLower = new Map(), appliedCanonicalByLower = new Map(), activeSliceHashes = {};
    for (const [rawRel, rawSha] of normStore.appliedShaByRel.entries()) {
      const parsed = KvCacheLedger.parseSliceSpec(String(rawRel || ""));
      const cleanSha = String(rawSha || "").trim().toLowerCase();
      if (!cleanSha) continue;
      if (parsed.isSlice) {
        if (parsed.sliceKey) activeSliceHashes[parsed.sliceKey] = cleanSha;
        continue;
      }
      if (!parsed.relPath) continue;
      appliedByRelLower.set(parsed.relPath.toLowerCase(), cleanSha);
      appliedCanonicalByLower.set(parsed.relPath.toLowerCase(), parsed.relPath);
    }

    const unresolvedTurnNameCounts = new Map();
    for (const ev of fileEvents) {
      if (ev.relPath || ev.isExternalPack) continue;
      const tk = `${ev.uploadedTurn}::${ev.chipName.toLowerCase()}`;
      unresolvedTurnNameCounts.set(tk, (unresolvedTurnNameCounts.get(tk) || 0) + 1);
    }

    const latestFileByKey = new Map();
    for (const ev of fileEvents) {
      const evSlice = KvCacheLedger.parseSliceSpec(ev);
      let rowKey;
      if (evSlice.isSlice && evSlice.sliceKey) rowKey = `slice:${evSlice.sliceKey.toLowerCase()}`;
      else if (ev.relPath) rowKey = `rel:${KvCacheLedger._normalizeRelPathKey(ev.relPath).toLowerCase()}`;
      else if (ev.isExternalPack) rowKey = `ext:${ev.chipName.toLowerCase()}`;
      else {
        const tk = `${ev.uploadedTurn}::${ev.chipName.toLowerCase()}`;
        const hasDup = (unresolvedTurnNameCounts.get(tk) || 0) > 1;
        rowKey = ev.isAmbiguous || hasDup
          ? `ambig:t${ev.uploadedTurn}#${ev.chipIndexInTurn}:${ev.chipName.toLowerCase()}`
          : `chip:${ev.chipName.toLowerCase()}`;
      }
      latestFileByKey.set(rowKey, { ...ev, _sliceMeta: evSlice, rowKey });
    }
    return { appliedByRelLower, appliedCanonicalByLower, activeSliceHashes, latestFileByKey };
  }

  static _recordEventBaseOrSliceHashes(ev, evSlice, cleanEvRel, effectiveUploadedSha12, activeBaseHashes, activeSliceHashes) {
    if (cleanEvRel && effectiveUploadedSha12) {
      if (evSlice.isSlice && evSlice.sliceKey) activeSliceHashes[evSlice.sliceKey] = effectiveUploadedSha12;
      else activeBaseHashes[cleanEvRel] = effectiveUploadedSha12;
    }
    if (Array.isArray(ev.manifestEntries) && ev.manifestEntries.length > 0) {
      for (const m of ev.manifestEntries) {
        const mSlice = KvCacheLedger.parseSliceSpec(m);
        const mSha = m?.sha256_12 ? String(m.sha256_12).toLowerCase() : "";
        if (!mSha || !mSlice.relPath) continue;
        if (mSlice.isSlice && mSlice.sliceKey) activeSliceHashes[mSlice.sliceKey] = mSha;
        else activeBaseHashes[mSlice.relPath] = mSha;
      }
      return;
    }
    if (ev.manifestFileHashes && typeof ev.manifestFileHashes === "object") {
      for (const [mRel, mSha] of Object.entries(ev.manifestFileHashes)) {
        const mSlice = KvCacheLedger.parseSliceSpec(mRel);
        if (!mSha || !mSlice.relPath) continue;
        if (mSlice.isSlice && mSlice.sliceKey) activeSliceHashes[mSlice.sliceKey] = String(mSha).toLowerCase();
        else activeBaseHashes[mSlice.relPath] = String(mSha).toLowerCase();
      }
    }
  }

  static _evaluateLedgerFiles(fileEvents, runningRetainedTokens, compactedDetected, wsIndex, normStore) {
    const { appliedByRelLower, appliedCanonicalByLower, activeSliceHashes, latestFileByKey } =
      KvCacheLedger._collectAppliedAndLatestEvents(fileEvents, normStore);
    const activeBaseHashes = {}, kvFiles = [];

    for (const ev of latestFileByKey.values()) {
      const evSlice = ev._sliceMeta || KvCacheLedger.parseSliceSpec(ev);
      const cleanEvRel = evSlice.relPath || (ev.relPath ? KvCacheLedger._normalizeRelPathKey(ev.relPath) : null);
      const effectiveUploadedSha12 =
        (!evSlice.isSlice && cleanEvRel && appliedByRelLower.get(cleanEvRel.toLowerCase())) || ev.uploadedSha12 || null;
      const tokensSinceUpload = Math.max(0, runningRetainedTokens - ev.cumTokensAtUploadStart);
      const evicted = tokensSinceUpload >= GemxConfig.CONTEXT.EMPIRICAL_COMPACTION_TOKENS || (compactedDetected && ev.uploadedTurn === 1);
      const staleBySha = Boolean(effectiveUploadedSha12 && ev.liveDiskSha12) && effectiveUploadedSha12 !== ev.liveDiskSha12;
      const staleByMtime = !effectiveUploadedSha12 && Boolean(ev.uploadedMtime && ev.liveDiskMtime) && ev.liveDiskMtime > ev.uploadedMtime + 0.5;

      let status = KvCacheLedger.FILE_STATUS.ACTIVE;
      if (evicted) status = KvCacheLedger.FILE_STATUS.COMPACTED;
      else if (staleBySha || staleByMtime) status = KvCacheLedger.FILE_STATUS.STALE_ON_DISK;
      else if (runningRetainedTokens >= GemxConfig.CONTEXT.GREEN_MAX_TOKENS && tokensSinceUpload >= GemxConfig.CONTEXT.NEAR_HORIZON_AGE_TOKENS) {
        status = KvCacheLedger.FILE_STATUS.NEAR_HORIZON;
      }

      const constituentFiles = KvCacheLedger._hydrateConstituentFiles(ev.manifestEntries, status, wsIndex, appliedByRelLower);
      const staleConstituentCount = constituentFiles.filter((cf) => cf.status === KvCacheLedger.FILE_STATUS.STALE_ON_DISK).length;
      if (staleConstituentCount > 0 && status !== KvCacheLedger.FILE_STATUS.COMPACTED) status = KvCacheLedger.FILE_STATUS.STALE_ON_DISK;
      KvCacheLedger._recordEventBaseOrSliceHashes(ev, evSlice, cleanEvRel, effectiveUploadedSha12, activeBaseHashes, activeSliceHashes);

      kvFiles.push({
        rowKey: ev.rowKey, chipName: ev.chipName, relPath: cleanEvRel,
        isSlice: evSlice.isSlice, sliceSelector: evSlice.sliceSelector || null, sliceKind: evSlice.sliceKind, sliceKey: evSlice.sliceKey,
        isAmbiguous: Boolean(ev.isAmbiguous), ambiguousCandidates: ev.ambiguousCandidates || [], isExternalPack: Boolean(ev.isExternalPack),
        uploadedTurn: ev.uploadedTurn, bytes: ev.bytes, estTokens: ev.estTokens, tokensSinceUpload,
        uploadedSha12: effectiveUploadedSha12, liveDiskSha12: ev.liveDiskSha12, status, constituentFiles, staleConstituentCount,
        needsReattach: status === KvCacheLedger.FILE_STATUS.COMPACTED || status === KvCacheLedger.FILE_STATUS.STALE_ON_DISK,
      });
    }

    for (const [relLow, appliedSha] of appliedByRelLower.entries()) {
      const canonicalRel = appliedCanonicalByLower.get(relLow);
      for (const existingKey of Object.keys(activeBaseHashes)) {
        if (KvCacheLedger._normalizeRelPathKey(existingKey).toLowerCase() === relLow && existingKey !== canonicalRel) {
          delete activeBaseHashes[existingKey];
        }
      }
      if (canonicalRel) activeBaseHashes[canonicalRel] = appliedSha;
    }
    return { kvFiles, activeBaseHashes, activeSliceHashes };
  }

  static _resolveTurnAndVerificationMeta(effectiveContextTokens, compactedDetected, turnCount, kvGuardSummary) {
    const turnAmber = GemxConfig.CONTEXT.TURN_AMBER_THRESHOLD || 20;
    const turnRed = GemxConfig.CONTEXT.TURN_RED_THRESHOLD || 24;
    const turnBand = turnCount >= turnRed ? "RED" : turnCount >= turnAmber ? "YELLOW" : "GREEN";
    const band = GemxConfig.classifyContextBand(effectiveContextTokens, compactedDetected, turnCount);
    const kvVerifiedTurn = kvGuardSummary?.verifiedTurn || null;
    const kvVerifiedState = compactedDetected
      ? "COMPACTED"
      : kvVerifiedTurn
      ? "VERIFIED"
      : turnCount >= 10
      ? "HIGH_TURN_RISK"
      : "UNVERIFIED";
    return {
      band, turnBand,
      turnAmberGateReached: turnCount >= turnAmber && turnCount < turnRed,
      turnRedGateReached: turnCount >= turnRed,
      kvVerifiedTurn, kvVerifiedState,
    };
  }

  /** Computes cumulative retained KV tokens, adaptive context gates, file status, and base hashes. */
  static computeLedger(turns = [], workspaceFiles = [], uploadedRegistryInput = null, kvGuardSummary = null) {
    const wsIndex = KvCacheLedger.indexWorkspaceFiles(workspaceFiles);
    const normStore = KvCacheLedger._normalizeUploadStore(uploadedRegistryInput);
    const consumedEventIndices = new Set();

    let runningRetainedTokens = 0;
    let compactedDetected = Boolean(kvGuardSummary && kvGuardSummary.compacted);
    let compactedAtTurn = kvGuardSummary?.compactedAtTurn || null;
    const turnMetrics = [], fileEvents = [];

    for (const turn of turns) {
      const cumTokensBeforeTurn = runningRetainedTokens;
      const claimedInTurn = new Set();
      const rawChips = Array.isArray(turn.attachedChips) ? turn.attachedChips : [];
      const rawHints = Array.isArray(turn.attachedChipHints) ? turn.attachedChipHints : [];
      const chipMetas = rawChips.map((chipName, idx) => {
        const input = rawHints[idx] && rawHints[idx].name === chipName ? rawHints[idx] : chipName;
        return KvCacheLedger.matchChipToFileMeta(input, wsIndex, uploadedRegistryInput, claimedInTurn, consumedEventIndices);
      });

      const attachedFileBytes = chipMetas.reduce((acc, m) => acc + (m.bytes || 0), 0);
      const attachedFileTokens = chipMetas.reduce((acc, m) => acc + (m.estTokens || 0), 0);
      const promptTokens = GemxConfig.estimateTokensForText(turn.promptText || "", false);
      const inputTokens = attachedFileTokens + promptTokens;
      const thoughtTokens = turn.thinking && Number.isFinite(turn.thinking.thoughtTokens) ? turn.thinking.thoughtTokens : 0;
      const outputTokens = Number.isFinite(turn.visibleOutputTokens) ? turn.visibleOutputTokens : 0;
      const retainedTurnTokens = inputTokens + outputTokens;
      runningRetainedTokens += retainedTurnTokens;

      const kvVerifiedIntact = Boolean(
        (turn.kvVerification && turn.kvVerification.verified === true && !turn.kvVerification.compacted && !turn.kvVerification.proofMissing) ||
        (kvGuardSummary && kvGuardSummary.compacted === false && Number(kvGuardSummary.verifiedTurn) >= Number(turn.turnNumber || 0))
      );
      const turnCompacted = Boolean(
        turn.kvVerification?.compacted ||
        turn.kvVerification?.proofMissing ||
        (!kvVerifiedIntact && turn.telemetry && turn.telemetry.compacted)
      );
      if (turnCompacted) {
        compactedDetected = true;
        if (compactedAtTurn === null) compactedAtTurn = turn.turnNumber;
      }
      chipMetas.forEach((cm, chipIdx) => {
        fileEvents.push({ ...cm, uploadedTurn: turn.turnNumber, chipIndexInTurn: chipIdx + 1, cumTokensAtUploadStart: cumTokensBeforeTurn });
      });
      turnMetrics.push({
        turnNumber: turn.turnNumber, promptGear: turn.promptGear, promptPreview: turn.promptPreview,
        attachedCount: chipMetas.length, attachedFileBytes, attachedFileTokens, promptTokens, inputTokens,
        thoughtTokens, thoughtDurationSec: turn.thinking ? turn.thinking.durationSec : null,
        outputTokens, retainedTurnTokens, cumulativeKvTokens: runningRetainedTokens,
        outputCeilingPct: turn.outputCeilingPct, reportedTokens: turn.telemetry ? turn.telemetry.reportedTokens : null,
        runtimeEffort: turn.telemetry ? turn.telemetry.runtimeEffort : null, compacted: turnCompacted,
      });
    }

    if (runningRetainedTokens >= GemxConfig.CONTEXT.EMPIRICAL_COMPACTION_TOKENS) compactedDetected = true;
    const { kvFiles, activeBaseHashes, activeSliceHashes } = KvCacheLedger._evaluateLedgerFiles(
      fileEvents, runningRetainedTokens, compactedDetected, wsIndex, normStore
    );
    const stagedSeedFallback = turnMetrics.length === 0
      ? normStore.uploadEvents.reduce(
          (sum, ev) =>
            sum +
            KvCacheLedger.estimateAttachmentTokens(ev?.bytes || 0, ev?.rel_path || ev?.name || "", {
              durationSec: ev?.duration_sec ?? ev?.durationSec ?? null,
            }),
          0
        )
      : 0;
    const rawSeedTokens = turnMetrics.length > 0 ? turnMetrics[0].inputTokens : stagedSeedFallback;
    const adaptiveGates = GemxConfig.computeAdaptiveContextGates(rawSeedTokens);
    const latestReported = turnMetrics.length > 0 ? turnMetrics[turnMetrics.length - 1].reportedTokens : null;
    const effectiveContextTokens = runningRetainedTokens;
    const ceilingPct = Number(((effectiveContextTokens / GemxConfig.CONTEXT.MAX_WINDOW_TOKENS) * 100).toFixed(1));
    const meta = KvCacheLedger._resolveTurnAndVerificationMeta(
      effectiveContextTokens, compactedDetected, turnMetrics.length, kvGuardSummary
    );

    return {
      turnCount: turnMetrics.length, seedTokens: adaptiveGates.seedTokens,
      softGateTokens: adaptiveGates.softGateTokens, hardWallTokens: adaptiveGates.hardWallTokens,
      retainedKvTokens: runningRetainedTokens, effectiveContextTokens, latestReportedTokens: latestReported, ceilingPct,
      band: meta.band, turnBand: meta.turnBand,
      turnAmberGateReached: meta.turnAmberGateReached, turnRedGateReached: meta.turnRedGateReached,
      compactedDetected, compactedAtTurn, kvVerifiedState: meta.kvVerifiedState, kvVerifiedTurn: meta.kvVerifiedTurn,
      evictedSummary: kvGuardSummary?.evictedSummary || "",
      turnMetrics, kvFiles, activeBaseHashes, activeSliceHashes,
    };
  }
}
