/**
 * One-turn sprint batch file hydrator, >= 12 KB read-pack attachment adapter,
 * and stale unapplied-block replay guard for GemX (v1.13.4).
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";
import { KvCacheLedger } from "./KvCacheLedger.js";
import { ModelTierExecutionHelper } from "./ModelTierExecutionHelper.js";
import { SprintBatchTableView } from "./SprintBatchTableView.js";
import { SprintCorpusWaveHydrator } from "./SprintCorpusWaveHydrator.js";
import { SprintEntropyBatchAdvisor } from "./SprintEntropyBatchAdvisor.js";
import { SprintHydrationSlicePlanner } from "./SprintHydrationSlicePlanner.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintTurnWatermarkGuard } from "./SprintTurnWatermarkGuard.js";

const WAIT_STREAM_METHOD_CACHE = new WeakMap();

/** Pre-attaches missing batch expected_files, wires read packs, and filters stale unapplied blocks. */
export class SprintBatchHydrator {
  /** Minimum byte threshold classifying an existing code file as a priority PATCH target. */
  static PATCH_PRIORITY_BYTES = 12 * 1024;

  /** Hard per-pack byte ceiling (180 KB) for pre-attached batch hydration packs. */
  static MAX_HYDRATE_PACK_BYTES = 180 * 1024;

  /** Maximum on-disk byte size (60 KB) for auto-hydrating 1:1 lib/ counterparts of expected TestClass files. */
  static MAX_COUNTERPART_BYTES = 60 * 1024;

  /** Single-file full-hydration byte ceiling (80 KB); >60 KB prompt-targeted files use #Symbol slices. */
  static MAX_FULL_HYDRATE_FILE_BYTES = 80 * 1024;

  /** Maximum number of #Symbol slice specs requested per batch for > 80 KB monolith targets. */
  static MAX_MONOLITH_SLICE_SPECS = 24;

  static _indexWorkspaceBytes(workspaceFiles = [], preflightFiles = []) {
    const existingOnDiskLow = new Set(), explicitlyMissingLow = new Set(), bytesByLow = new Map(), linesByLow = new Map(), canonicalByLow = new Map();
    for (const wf of [...(Array.isArray(workspaceFiles) ? workspaceFiles : []), ...(Array.isArray(preflightFiles) ? preflightFiles : [])]) {
      if (!wf) continue;
      const clean = SprintBatchHydrator.normalizeRelPath(wf.rel_path || wf.path || ""), low = clean.toLowerCase();
      if (clean && wf.exists === false) explicitlyMissingLow.add(low);
      else if (clean) {
        existingOnDiskLow.add(low);
        if (!canonicalByLow.has(low)) canonicalByLow.set(low, clean);
        const sz = Math.max(0, Number(wf.bytes) || 0), ln = Math.max(0, Number(wf.lines) || 0);
        if (!bytesByLow.has(low) || sz > 0) bytesByLow.set(low, sz);
        if (!linesByLow.has(low) || ln > 0) linesByLow.set(low, ln);
      }
      for (const mf of Array.isArray(wf.manifest_files) ? wf.manifest_files : []) {
        const mClean = SprintBatchHydrator.normalizeRelPath(mf?.rel_path || ""), mLow = mClean.toLowerCase();
        if (!mClean || mf?.is_slice || String(mf?.requested_spec || "").includes("#")) continue;
        existingOnDiskLow.add(mLow);
        if (!canonicalByLow.has(mLow)) canonicalByLow.set(mLow, mClean);
        const mBytes = Math.max(0, Number(mf?.bytes) || 0), mLines = Math.max(0, Number(mf?.lines) || 0);
        if (!bytesByLow.has(mLow) || mBytes > 0) bytesByLow.set(mLow, mBytes);
        if (!linesByLow.has(mLow) || mLines > 0) linesByLow.set(mLow, mLines);
      }
    }
    return { existingOnDiskLow, explicitlyMissingLow, bytesByLow, linesByLow, canonicalByLow };
  }

  static _extractManifestEntries(spec = null) {
    if (!spec || typeof spec !== "object") return [];
    const content = typeof spec.content === "string" ? spec.content : "";
    const rawEntries = Array.isArray(spec.manifest_files) && spec.manifest_files.length > 0
      ? spec.manifest_files
      : (spec.packed && content ? HodoBridgeClient.parseBundleManifestEntries(content) : []);
    if (!content || rawEntries.length === 0 || !/^# METACLAW (?:READ SLICES|DISCOVERY) PACK\b/m.test(content)) return rawEntries;
    const sliceHeaderByRelLow = new Map(), fullFileLow = new Set();
    const hdrRe = /^(?:####|FILE:)\s+`?([^\s(#`]+)(?:#([^\s(`]+))?`?(?:\s+\((?:lines\s+(\d+)\s*-\s*(\d+)|[^)]*)\))?/gm;
    for (const m of content.matchAll(hdrRe)) {
      const rel = SprintBatchHydrator.normalizeRelPath(m[1]), rLow = rel.toLowerCase();
      if (!rLow) continue;
      const sliceTok = m[2] || (m[3] && m[4] ? `L${m[3]}-L${m[4]}` : "");
      if (sliceTok) sliceHeaderByRelLow.set(rLow, `${rel}#${sliceTok}`);
      else fullFileLow.add(rLow);
    }
    if (sliceHeaderByRelLow.size === 0) return rawEntries;
    return rawEntries.map((item) => {
      const parsed = KvCacheLedger.parseSliceSpec(item), low = parsed.relPath.toLowerCase();
      if (parsed.isSlice || fullFileLow.has(low)) return item;
      const hdrSpec = sliceHeaderByRelLow.get(low);
      return hdrSpec ? { ...item, requested_spec: hdrSpec, is_slice: true } : item;
    });
  }

  static _collectSpecRelsLow(fileSpecs = []) {
    const out = new Set();
    const addItem = (item) => {
      const p = KvCacheLedger.parseSliceSpec(item);
      const key = p.isSlice && p.sliceKey ? p.sliceKey : p.relPath;
      if (key) out.add(key.toLowerCase());
    };
    for (const spec of Array.isArray(fileSpecs) ? fileSpecs : []) {
      if (!spec) continue;
      if (!spec.packed) addItem(spec);
      for (const m of SprintBatchHydrator._extractManifestEntries(spec)) addItem(m);
    }
    return out;
  }

  static _isTestMirrorRel(relPath = "", derivedMirrorsLow = null) {
    const clean = SprintBatchHydrator.normalizeRelPath(relPath);
    const low = clean.toLowerCase();
    if (derivedMirrorsLow instanceof Set && derivedMirrorsLow.has(low)) return true;
    const leaf = clean.split("/").pop() || "";
    return /\/tests\//.test(`/${clean}`) && /^Test[A-Za-z0-9_]/.test(leaf);
  }

  /** Derives the 1:1 lib/ counterpart path for a s/tests/lib/ TestClass workspace path, or null. */
  static deriveLibCounterpartPath(relPath = "") {
    const clean = SprintBatchHydrator.normalizeRelPath(relPath);
    const m = clean.match(/^([^/]+)\/tests\/(?:(.+)\/)?Test([A-Z][A-Za-z0-9_$]*\.(?:py|js|mjs|cjs))$/);
    if (!m) return null;
    const [, proj, mid, rest] = m;
    const candidate = `${proj}/lib/${mid ? `${mid}/` : ""}${rest}`;
    if (proj !== "common" && candidate.toLowerCase().includes("/lib/javascript/mxy/core/")) {
      return null;
    }
    return candidate;
  }

  static _collectAttachedLow(existingFileSpecs = [], ledger = null, ignoreActiveBaseHashes = false, sliceLowOut = null) {
    const attachedLow = new Set(), sliceLow = sliceLowOut instanceof Set ? sliceLowOut : new Set();
    const fullSeenLow = new Set();
    for (const key of SprintBatchHydrator._collectSpecRelsLow(existingFileSpecs)) {
      if (!key) continue;
      if (key.includes("#")) sliceLow.add(key.split("#", 1)[0]);
      else { attachedLow.add(key); fullSeenLow.add(key); }
    }
    if (ledger && typeof ledger === "object") {
      const visitKvItem = (kf) => {
        if (!kf || kf.compacted || kf.status === "EVICTED") return;
        const parsed = KvCacheLedger.parseSliceSpec(kf);
        const low = parsed.relPath ? parsed.relPath.toLowerCase() : "";
        if (low && (kf.isSlice || kf.is_slice || parsed.isSlice)) sliceLow.add(low);
        else if (low) { attachedLow.add(low); fullSeenLow.add(low); }
        for (const cf of Array.isArray(kf.constituentFiles) ? kf.constituentFiles : []) visitKvItem(cf);
      };
      for (const kf of Array.isArray(ledger.kvFiles) ? ledger.kvFiles : []) visitKvItem(kf);
      if (!ignoreActiveBaseHashes) {
        const hashKeys = Object.keys(ledger.activeBaseHashes || {});
        for (const rel of hashKeys) {
          const p = KvCacheLedger.parseSliceSpec(rel);
          if (p.isSlice && p.relPath) sliceLow.add(p.relPath.toLowerCase());
        }
        for (const rel of hashKeys) {
          const p = KvCacheLedger.parseSliceSpec(rel), low = p.relPath ? p.relPath.toLowerCase() : "";
          if (low && !p.isSlice && (!sliceLow.has(low) || fullSeenLow.has(low))) attachedLow.add(low);
        }
      }
    }
    return attachedLow;
  }

  static _mergeUniqueFileSpecs(existingSpecs = [], addedSpecs = []) {
    const base = Array.isArray(existingSpecs) ? existingSpecs.filter(Boolean) : [];
    const keyOf = (s) => String(s.upload_name || s.uploadName || s.name || "") + "::" + String(s.sha256_12 || "");
    const seenKeys = new Set(base.map(keyOf)), seenRels = SprintBatchHydrator._collectSpecRelsLow(base), out = [...base];
    for (const spec of Array.isArray(addedSpecs) ? addedSpecs : []) {
      if (!spec || seenKeys.has(keyOf(spec))) continue;
      const specRels = SprintBatchHydrator._collectSpecRelsLow([spec]);
      if (specRels.size > 0 && Array.from(specRels).every((r) => seenRels.has(r))) continue;
      seenKeys.add(keyOf(spec));
      for (const r of specRels) seenRels.add(r);
      out.push(spec);
    }
    return out;
  }

  static _filterCleanKvFilesForRetry(kvFiles = [], turns = null) {
    const list = Array.isArray(kvFiles) ? kvFiles : [];
    if (!Array.isArray(turns) || turns.length === 0) return list;
    const failedNums = new Set(), cleanNums = new Set();
    for (const t of turns) {
      const tNum = Number(t?.turnNumber) || 0;
      if (tNum <= 0) continue;
      const rawModel = String(t?.responseText || t?.modelText || "");
      const failed = Boolean(
        t.explicitError || t.explicitErrorText || t.hasExplicitError || t.aborted || t.isAborted ||
        t.streamError || t.hasUnclosedFence || t.failureVerdict?.isFailed || t.telemetry?.compacted ||
        /HARD STOP\s*[\u2014-]\s*CARBON HIGH VERIFICATION FAILED/i.test(rawModel)
      );
      (failed ? failedNums : cleanNums).add(tNum);
    }
    return failedNums.size === 0 ? list : list.filter((kf) => {
      const tNum = Number(kf?.turnNumber || kf?.lastTurnNumber || kf?.firstTurnNumber) || 0;
      return !(tNum > 0 && failedNums.has(tNum) && !cleanNums.has(tNum));
    });
  }

  /** Order batch, config, counterpart, and prior files within maxPackBytes. */
  static prioritizeAndCapBatchFiles(relPaths = [], { expectedFiles = [], priorBatchFiles = [], bytesByLow = null, maxPackBytes = SprintBatchHydrator.MAX_HYDRATE_PACK_BYTES } = {}) {
    const hasExplicitExpected = Array.isArray(expectedFiles) && expectedFiles.length > 0;
    const expectedLowSet = new Set((hasExplicitExpected ? expectedFiles : relPaths).map((p) => SprintBatchHydrator.normalizeRelPath(p).toLowerCase()).filter(Boolean));
    const priorLowSet = new Set((priorBatchFiles || []).map((p) => SprintBatchHydrator.normalizeRelPath(p).toLowerCase()).filter(Boolean));
    const derivedMirrorsLow = new Set();
    for (const rawExp of hasExplicitExpected ? expectedFiles : relPaths) {
      const mirror = SprintPlanReducer.deriveTestMirrorPath?.(rawExp);
      if (mirror) derivedMirrorsLow.add(SprintBatchHydrator.normalizeRelPath(mirror).toLowerCase());
    }
    const pinned = [], patchTargets = [], largeMirrors = [], smallMirrors = [], remaining = [], counterparts = [], priorHandoff = [], seen = new Set();
    for (const raw of Array.isArray(relPaths) ? relPaths : []) {
      const clean = SprintBatchHydrator.normalizeRelPath(raw), low = clean.toLowerCase();
      if (!clean || seen.has(low)) continue;
      seen.add(low);
      if (expectedLowSet.has(low) && SprintHydrationSlicePlanner.isUnconditionalConfigPath(clean)) { pinned.push(clean); continue; }
      if (hasExplicitExpected && !expectedLowSet.has(low)) { (priorLowSet.has(low) ? priorHandoff : counterparts).push(clean); continue; }
      const sz = bytesByLow instanceof Map ? Math.max(0, Number(bytesByLow.get(low)) || 0) : 0, isMirror = SprintBatchHydrator._isTestMirrorRel(clean, derivedMirrorsLow);
      if (!isMirror && !BinaryMediaSpecHydrator.isBinaryMediaPath(clean) && sz >= SprintBatchHydrator.PATCH_PRIORITY_BYTES) patchTargets.push(clean);
      else if (isMirror && sz >= SprintBatchHydrator.PATCH_PRIORITY_BYTES) largeMirrors.push(clean);
      else if (isMirror) smallMirrors.push(clean);
      else remaining.push(clean);
    }
    const cap = Number.isFinite(Number(maxPackBytes)) && Number(maxPackBytes) > 0 ? Number(maxPackBytes) : 0, picked = [...pinned];
    let usedBytes = pinned.reduce((acc, p) => acc + (bytesByLow instanceof Map ? Math.max(0, Number(bytesByLow.get(p.toLowerCase())) || 0) : 0), 0);
    for (const rel of [...patchTargets, ...largeMirrors, ...smallMirrors, ...remaining, ...counterparts, ...priorHandoff]) {
      const isBin = BinaryMediaSpecHydrator.isBinaryMediaPath(rel), sz = bytesByLow instanceof Map ? Math.max(0, Number(bytesByLow.get(rel.toLowerCase())) || 0) : 0;
      if (!isBin && cap > 0 && sz > 0 && usedBytes + sz > cap) continue;
      if (!isBin) usedBytes += sz;
      picked.push(rel);
    }
    return picked;
  }

  /** Normalizes a workspace-relative path to clean forward-slash notation. */
  static normalizeRelPath(rawPath = "") {
    return SprintPlanReducer.normalizeRelPath(String(rawPath || ""));
  }

  /** Collect unattached expected, config, harness, ref, and prior files. */
  static collectMissingBatchFiles(batch = null, { ledger = null, workspaceFiles = [], preflightFiles = [], targetProjects = [], promptText = "", existingFileSpecs = [], priorBatchFiles = [], maxPackBytes = SprintBatchHydrator.MAX_HYDRATE_PACK_BYTES, maxSingleFileBytes = SprintBatchHydrator.MAX_FULL_HYDRATE_FILE_BYTES, maxCounterpartBytes = SprintBatchHydrator.MAX_COUNTERPART_BYTES, ignoreActiveBaseHashes = false } = {}) {
    if (!batch || !Array.isArray(batch.expected_files) || batch.expected_files.length === 0) return [];
    const isCommonMirror = (p) => p.includes("/lib/javascript/mxy/core/") && !p.startsWith("common/");
    const specOnlyLow = SprintBatchHydrator._collectSpecRelsLow(existingFileSpecs);
    const sliceLow = new Set(), attachedLow = SprintBatchHydrator._collectAttachedLow(existingFileSpecs, ledger, ignoreActiveBaseHashes, sliceLow);
    const { existingOnDiskLow, explicitlyMissingLow, bytesByLow, linesByLow, canonicalByLow } = SprintBatchHydrator._indexWorkspaceBytes(workspaceFiles, preflightFiles);
    if (existingOnDiskLow.size === 0 && !batch.expected_files.some((r) => SprintHydrationSlicePlanner.isUnconditionalConfigPath(r))) return [];
    const singleCap = Number.isFinite(Number(maxSingleFileBytes)) ? Number(maxSingleFileBytes) : 0;
    const counterCap = Number.isFinite(Number(maxCounterpartBytes)) ? Number(maxCounterpartBytes) : 0;
    const sliceUpgradeCap = counterCap > 0 ? (singleCap > 0 ? Math.min(singleCap, counterCap) : counterCap) : singleCap;
    const candidates = [], bonusCounterparts = [], priorExtras = [], seen = new Set();
    for (const rawRel of batch.expected_files) {
      const rel = SprintBatchHydrator.normalizeRelPath(rawRel), low = rel.toLowerCase();
      if (!rel || isCommonMirror(low)) continue;
      if (SprintHydrationSlicePlanner.isUnconditionalConfigPath(rel)) {
        if (!seen.has(low) && !specOnlyLow.has(low) && !explicitlyMissingLow.has(low)) { seen.add(low); candidates.push(canonicalByLow.get(low) || rel); }
        continue;
      }
      const fBytes = bytesByLow.get(low) || 0, fLines = linesByLow.get(low) || 0;
      const preferSlice = SprintHydrationSlicePlanner.shouldPreferSliceHydration(rel, fBytes, { lines: fLines, batch, promptText, preflightFiles });
      const effCap = BinaryMediaSpecHydrator.isBinaryMediaPath(rel) ? 0 : (sliceLow.has(low) ? sliceUpgradeCap : singleCap);
      if (!preferSlice && !seen.has(low) && !attachedLow.has(low) && existingOnDiskLow.has(low) && !(effCap > 0 && fBytes > effCap)) {
        seen.add(low); candidates.push(canonicalByLow.get(low) || rel);
      }
      const libRel = SprintBatchHydrator.deriveLibCounterpartPath(rel), libLow = libRel ? libRel.toLowerCase() : "";
      if (libLow && !seen.has(libLow) && !attachedLow.has(libLow) && existingOnDiskLow.has(libLow) && !(counterCap > 0 && (bytesByLow.get(libLow) || 0) > counterCap)) {
        seen.add(libLow); bonusCounterparts.push(canonicalByLow.get(libLow) || libRel);
      }
    }
    for (const refRel of SprintHydrationSlicePlanner.collectAllNewPromptReferencedFiles(batch, { existingOnDiskLow, canonicalByLow, preflightFiles, targetProjects })) {
      const rLow = refRel.toLowerCase(), rBytes = bytesByLow.get(rLow) || 0;
      const refSlice = SprintHydrationSlicePlanner.shouldPreferSliceHydration(refRel, rBytes, { lines: linesByLow.get(rLow) || 0, batch, promptText, preflightFiles });
      if (!refSlice && !seen.has(rLow) && !attachedLow.has(rLow) && !(singleCap > 0 && rBytes > singleCap)) { seen.add(rLow); bonusCounterparts.push(refRel); }
    }
    for (const hRel of SprintHydrationSlicePlanner.discoverImportedHarnessFiles({ fileSpecs: existingFileSpecs, existingOnDiskLow, bytesByLow, canonicalByLow, attachedLow, maxCounterpartBytes: counterCap })) {
      const hLow = hRel.toLowerCase();
      if (!seen.has(hLow)) { seen.add(hLow); bonusCounterparts.push(hRel); }
    }
    for (const rawPrior of Array.isArray(priorBatchFiles) ? priorBatchFiles : []) {
      const pRel = SprintBatchHydrator.normalizeRelPath(rawPrior), pLow = pRel.toLowerCase(), isBinPrior = BinaryMediaSpecHydrator.isBinaryMediaPath(pRel);
      if (pLow && !isCommonMirror(pLow) && !seen.has(pLow) && !attachedLow.has(pLow) && existingOnDiskLow.has(pLow) && !(!isBinPrior && singleCap > 0 && (bytesByLow.get(pLow) || 0) > singleCap)) {
        seen.add(pLow); priorExtras.push(canonicalByLow.get(pLow) || pRel);
      }
    }
    const combined = [...candidates, ...bonusCounterparts, ...priorExtras];
    return combined.length === 0 ? [] : SprintBatchHydrator.prioritizeAndCapBatchFiles(combined, { expectedFiles: batch.expected_files, priorBatchFiles: priorExtras, bytesByLow, maxPackBytes });
  }

  /** Collects deduplicated prior-batch, remaining-batch, and 1:1 counterpart handoff paths. */
  static collectHandoffTargetFiles(plan = null, { remainingManifest = null, workspaceFiles = [], completedBatchIds = [], verifiedBatchFiles = [], priorBatchFiles = [] } = {}) {
    const { existingOnDiskLow, bytesByLow, canonicalByLow } = SprintBatchHydrator._indexWorkspaceBytes(workspaceFiles);
    const hasDiskIndex = existingOnDiskLow.size > 0;
    const resolveEligible = (rawPath, requireExisting = hasDiskIndex) => {
      const clean = SprintBatchHydrator.normalizeRelPath(rawPath);
      if (!clean || !SprintPlanReducer.isSafeRelPath(clean) || SprintPlanReducer.isAlwaysGatedPath(clean)) return null;
      if (clean === "hcip/data/meta_operations_manual.md" || (clean.includes("/lib/javascript/mxy/core/") && !clean.startsWith("core/"))) return null;
      const low = clean.toLowerCase();
      return requireExisting && !existingOnDiskLow.has(low) ? null : canonicalByLow.get(low) || clean;
    };
    const doneIdsLow = new Set((completedBatchIds || []).map((id) => String(id || "").trim().toLowerCase()).filter(Boolean));
    const curIdx = Math.max(0, Number(plan?.currentBatchIndex ?? plan?.current_batch_index) || 0);
    const rawPrior = [...(plan?.priorBatchFiles || []), ...(plan?.prior_batch_files || []), ...(priorBatchFiles || [])];
    for (const [idx, b] of (Array.isArray(plan?.batches) ? plan.batches : []).entries()) {
      if (!b || b.synthetic || String(b.id) === "0") continue;
      if (idx < curIdx || doneIdsLow.has(String(b.id || "").trim().toLowerCase()) || String(b.status || "").toUpperCase() === "DONE") {
        rawPrior.push(...(b.expected_files || []), ...(b.written_files || []));
        for (const ew of b.external_writes || []) rawPrior.push(typeof ew === "string" ? ew : ew?.rel_path || "");
      }
    }
    rawPrior.push(...(Array.isArray(verifiedBatchFiles) ? verifiedBatchFiles : []));
    const seenLow = new Set(), priorFiles = [], remainingFiles = [], counterpartFiles = [];
    const pushInto = (arr, rawPath, reqExist) => {
      const res = resolveEligible(rawPath, reqExist);
      const low = res ? res.toLowerCase() : "";
      if (low && !seenLow.has(low)) {
        seenLow.add(low);
        arr.push(res);
      }
    };
    for (const p of rawPrior) pushInto(priorFiles, p, hasDiskIndex);
    const remBatches = Array.isArray(remainingManifest?.batches) ? remainingManifest.batches : (plan?.batches || []).slice(curIdx);
    for (const b of remBatches) {
      if (!b || b.synthetic || String(b.id) === "0") continue;
      for (const rel of b.expected_files || []) {
        if (hasDiskIndex) pushInto(remainingFiles, rel, true);
        const libRel = SprintBatchHydrator.deriveLibCounterpartPath(rel);
        if (libRel && hasDiskIndex && (bytesByLow.get(libRel.toLowerCase()) || 0) <= SprintBatchHydrator.MAX_COUNTERPART_BYTES) pushInto(counterpartFiles, libRel, true);
      }
    }
    return { priorFiles, remainingFiles, counterpartFiles, allFiles: [...priorFiles, ...remainingFiles, ...counterpartFiles] };
  }

  /** Formats a deterministic <= 20-char hydrate pack filename strictly from sprintId and batchId. */
  static formatHydratePackName(sprintId = "", batchId = "b") {
    const sClean = String(sprintId || "").trim(), bClean = String(batchId || "b").trim() || "b";
    return sClean ? SprintPlanReducer.formatSprintPackName(sClean, bClean) : SprintPlanReducer.formatSprintPackName(bClean);
  }

  /** Register packed or individual fileSpecs onto injector and compactionGuard. */
  static registerHydratedSpecs(fileSpecs = [], { injector = null, compactionGuard = null } = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs.filter(Boolean) : [];
    if (specs.length === 0) return [];
    compactionGuard?.ingestFileSpecs?.(specs);
    for (const spec of specs) {
      const content = typeof spec.content === "string" ? spec.content : "", extracted = SprintBatchHydrator._extractManifestEntries(spec);
      const manifestEntries = extracted.length > 0 ? extracted : undefined, directParsed = spec.packed ? null : KvCacheLedger.parseSliceSpec(spec);
      const uploadedRel = spec.packed ? undefined : (directParsed?.isSlice ? directParsed.sliceKey || undefined : directParsed?.relPath || spec.rel_path || undefined);
      const rawDur = spec.duration_sec ?? spec.durationSec;
      const durationSec = rawDur !== undefined && rawDur !== null && rawDur !== "" && Number.isFinite(Number(rawDur)) && Number(rawDur) > 0 ? Number(rawDur) : null;
      injector?.recordUploadedFile?.({
        name: spec.name || "batch_pack.txt", uploadName: spec.upload_name || spec.uploadName || spec.name || "batch_pack.txt",
        rel_path: uploadedRel, bytes: Number(spec.size_bytes ?? spec.bytes) || content.length || 0, lines: Number(spec.lines) || 0,
        ...(durationSec !== null ? { duration_sec: durationSec, durationSec } : {}),
        sha256_12: spec.sha256_12 || undefined, manifestEntries, isActualUpload: true,
      });
      if (Array.isArray(manifestEntries) && typeof injector?.recordAppliedHashes === "function") {
        const shaMap = {};
        for (const m of manifestEntries) {
          if (!m?.sha256_12) continue;
          const mParsed = KvCacheLedger.parseSliceSpec(m), targetKey = mParsed.isSlice ? mParsed.sliceKey : mParsed.relPath;
          if (targetKey) shaMap[targetKey] = m.sha256_12;
        }
        if (Object.keys(shaMap).length > 0) injector.recordAppliedHashes(shaMap);
      } else if (!spec.packed && uploadedRel && spec.sha256_12) {
        injector?.recordAppliedHashes?.({ [uploadedRel]: spec.sha256_12 });
      }
    }
    return specs;
  }

  /** Extracts and registers >= 12 KB read_slices_pack.txt file_specs from POST /read-files data. */
  static extractReadPackSpecs(readData = null, { injector = null, compactionGuard = null } = {}) {
    if (!readData || typeof readData !== "object") return [];
    const filesList = [...(Array.isArray(readData.files) ? readData.files : []), ...(Array.isArray(readData.read_files) ? readData.read_files : [])];
    const sliceByLow = new Map(), fullLow = new Set(), rMap = {};
    for (const f of filesList) {
      if (!f) continue;
      const parsed = KvCacheLedger.parseSliceSpec(f), low = parsed.relPath ? parsed.relPath.toLowerCase() : "";
      if (parsed.isSlice && low && parsed.sliceKey) sliceByLow.set(low, parsed.sliceKey);
      else if (low) fullLow.add(low);
      if (f.exists && f.sha256_12) {
        const key = parsed.isSlice ? parsed.sliceKey : parsed.relPath;
        if (key) rMap[key] = f.sha256_12;
      }
    }
    if (Object.keys(rMap).length > 0 && typeof injector?.recordAppliedHashes === "function") injector.recordAppliedHashes(rMap);
    const rawSpecs = Array.isArray(readData.file_specs) ? readData.file_specs.filter(Boolean) : [];
    if (rawSpecs.length === 0) return [];
    const specs = sliceByLow.size === 0 ? rawSpecs : rawSpecs.map((sp) => {
      if (!Array.isArray(sp.manifest_files) || sp.manifest_files.length === 0) return sp;
      const manifest_files = sp.manifest_files.map((mf) => {
        const mp = KvCacheLedger.parseSliceSpec(mf), low = mp.relPath.toLowerCase();
        return !mp.isSlice && !fullLow.has(low) && sliceByLow.has(low) ? { ...mf, is_slice: true, requested_spec: sliceByLow.get(low) } : mf;
      });
      return { ...sp, manifest_files };
    });
    return SprintBatchHydrator.registerHydratedSpecs(specs, { injector, compactionGuard });
  }

  /** Injects a backtick-free Pre-Batch Mechanical Contract block idempotently into promptText. */
  static injectPreBatchContract(promptText = "", contractMarkdown = "") {
    const base = String(promptText || ""), clean = String(contractMarkdown || "").replace(/\x60/g, "").trim();
    if (!base || !clean || base.includes("### PRE-BATCH MECHANICAL CONTRACT")) return base;
    const gateIdx = base.indexOf("\n### PRE-EMIT MECHANICAL GATE CHECKLIST");
    if (gateIdx !== -1) return base.slice(0, gateIdx) + "\n" + clean + "\n" + base.slice(gateIdx);
    const kvIdx = base.search(/\n\[WMC-KV\b/);
    return kvIdx !== -1 ? base.slice(0, kvIdx) + "\n\n" + clean + base.slice(kvIdx) : base.trimEnd() + "\n\n" + clean;
  }

  static _selectMonolithSliceSpecs(oversizedRels = [], opts = {}) {
    return SprintHydrationSlicePlanner.selectMonolithSliceSpecs(oversizedRels, opts);
  }

  static _injectInlineSliceBlock(promptText = "", formattedReply = "") {
    const base = String(promptText || ""), reply = String(formattedReply || "").trim();
    if (!base || !reply || base.includes(reply)) return base;
    const gateIdx = base.indexOf("\n### PRE-EMIT MECHANICAL GATE CHECKLIST");
    return gateIdx !== -1 ? base.slice(0, gateIdx) + "\n\n" + reply + "\n" + base.slice(gateIdx) : base.trimEnd() + "\n\n" + reply;
  }

  static async _hydrateMonolithSlices(ctrl, batch, rawSearchPrompt, pfFiles, pfData, workspaceFiles, rawLedger, mergedSpecs, nextPrompt, provenance, opts = {}) {
    if (typeof ctrl.bridge?.readFiles !== "function") return { specs: mergedSpecs, prompt: nextPrompt, changed: false };
    const hasSources = (Array.isArray(workspaceFiles) && workspaceFiles.length > 0) || pfFiles.length > 0 || Boolean(pfData?.monolith_slice_specs?.length);
    const maxSingle = opts.maxSingleFileBytes ?? SprintBatchHydrator.MAX_FULL_HYDRATE_FILE_BYTES;
    if (!hasSources || !(maxSingle > 0)) return { specs: mergedSpecs, prompt: nextPrompt, changed: false };
    const sliceLow = new Set(), attachedLow = SprintBatchHydrator._collectAttachedLow(mergedSpecs, rawLedger, Boolean(opts.ignoreActiveBaseHashes), sliceLow);
    const idx = SprintBatchHydrator._indexWorkspaceBytes(workspaceFiles, pfFiles);
    const sliceSpecs = SprintHydrationSlicePlanner.planMonolithSliceSpecs(batch, {
      rawSearchPrompt, preflightFiles: pfFiles, preflightData: pfData, ...idx, attachedLow,
      existingFileSpecs: mergedSpecs, targetProjects: ctrl.state?.plan?.target_projects || [],
      sliceThresholdBytes: Math.min(maxSingle, SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES),
    });
    if (sliceSpecs.length === 0) return { specs: mergedSpecs, prompt: nextPrompt, changed: false };
    try {
      const rRes = await ctrl.bridge.readFiles({ files: sliceSpecs, ...provenance });
      if (!rRes?.ok || !rRes.data) return { specs: mergedSpecs, prompt: nextPrompt, changed: false };
      const linesMap = SprintEntropyBatchAdvisor.buildLineCountLookup(pfFiles, workspaceFiles, rRes.data.file_specs);
      const rawReadData = Array.isArray(rRes.data.file_specs) ? { ...rRes.data, file_specs: SprintEntropyBatchAdvisor.stampHydratedSpecs(rRes.data.file_specs, linesMap) } : rRes.data;
      const packSpecs = SprintBatchHydrator.extractReadPackSpecs(rawReadData, { injector: ctrl.injector || null, compactionGuard: ctrl.compactionGuard || null });
      if (packSpecs.length > 0) return { specs: SprintBatchHydrator._mergeUniqueFileSpecs(mergedSpecs, packSpecs), prompt: nextPrompt, changed: true };
      if (typeof rRes.data.formatted_reply === "string" && rRes.data.formatted_reply.trim()) {
        const updatedPrompt = SprintBatchHydrator._injectInlineSliceBlock(nextPrompt, SprintEntropyBatchAdvisor.stampHydratedTextHeaders(rRes.data.formatted_reply, linesMap));
        return { specs: mergedSpecs, prompt: updatedPrompt, changed: updatedPrompt !== nextPrompt };
      }
    } catch (_) {}
    return { specs: mergedSpecs, prompt: nextPrompt, changed: false };
  }

  static _resolveConsecutiveStreamDrops(ctrl, stepSpec = {}, provenance = {}, opts = {}) {
    const scope = String(provenance?.chatScope || provenance?.chat_scope || ctrl?.pathScopeGetter?.() || "").trim();
    const explicit = opts?.consecutiveStreamDrops ?? opts?.consecutive_stream_drops ??
      provenance?.consecutive_stream_drops ?? provenance?.consecutiveStreamDrops ??
      stepSpec?.consecutive_stream_drops ?? stepSpec?.consecutiveStreamDrops;
    if (explicit !== undefined && explicit !== null && explicit !== "") return Math.max(0, Math.trunc(Number(explicit) || 0));
    const stDrops = Math.trunc(Number(ctrl?.state?.consecutiveStreamDrops ?? ctrl?.state?.consecutive_stream_drops) || 0);
    return Math.max(0, stDrops, Math.trunc(Number(scope && ctrl?._consecutiveDropsByScope?.get?.(scope)) || 0));
  }

  static _injectStreamDropAdvisory(promptText = "", drops = 0, batchId = "", chatScope = "") {
    return SprintEntropyBatchAdvisor.injectStreamDropAdvisory(promptText, drops, batchId, chatScope);
  }

  static _resolveStepTierRouting(ctrl, batch, stepSpec, nextPrompt, opts = {}) {
    const st = ctrl?.state || null, plan = st?.plan || null;
    const rawGear = String(stepSpec?.gear || batch?.gear || "").trim().toUpperCase();
    const tStrk = st?.inTestRepair ? Math.max(1, Number(st?.testRepairAttempts) || 0) : Math.max(0, Number(st?.testRepairAttempts) || 0);
    const sStrk = (st?.inQuarantineRepair || st?.in422QuarantineRepair) ? Math.max(1, Number(st?.syntaxRepairAttempts) || 0) : Math.max(0, Number(st?.syntaxRepairAttempts) || 0);
    const strikes = opts?.repairStrikes !== undefined ? Math.max(0, Math.trunc(Number(opts.repairStrikes) || 0)) : tStrk + sStrk;
    const planTier = !batch?.tier && (plan?.tier === GemxConfig.MODEL_TIERS.FRONTIER || (!rawGear && !stepSpec?.tier)) ? (plan?.tier || "") : "";
    const explicitKind = stepSpec?.kind || batch?.kind || plan?.kind || opts?.kind || "";
    const hasSignal = Boolean(
      opts?.resolveTierRouting || stepSpec?.resolveTierRouting || stepSpec?.tier || batch?.tier || planTier ||
      stepSpec?.model || batch?.model || plan?.model || explicitKind || (typeof ctrl?.hasPlan === "function" && ctrl.hasPlan()) ||
      opts?.activeModel || stepSpec?.activeModel || st?.activeModel || opts?.neonQuotaExhausted || st?.neonQuotaExhausted ||
      strikes > 0 || rawGear === "XHIGH" || /^\s*\[XHIGH\]/i.test(nextPrompt)
    );
    if (!hasSignal) return null;
    const kind = String(explicitKind || "impl").trim().toLowerCase() || "impl";
    const stData = ctrl?.bridge?.lastStatusData || null, rawCfg = opts?.tierConfig ?? st?.tierConfig ?? stData?.model_tiers ?? null;
    const tierConfig = rawCfg?.tier_defaults && !rawCfg.tiers ? { ...rawCfg, tiers: rawCfg.tier_defaults } : rawCfg;
    const rOpts = { activeModel: opts?.activeModel ?? stepSpec?.activeModel ?? st?.activeModel ?? "", freshChat: Boolean(opts?.freshChat ?? stepSpec?.freshChat), discoveredCatalog: opts?.discoveredCatalog ?? st?.discoveredCatalog ?? stData?.discovered_catalog ?? null, tierConfig, kind, isBatchStep: true, repairStrikes: strikes, neonQuotaExhausted: Boolean(opts?.neonQuotaExhausted ?? st?.neonQuotaExhausted) };
    const spec = { tier: stepSpec?.tier || batch?.tier || planTier || "", model: stepSpec?.model || batch?.model || plan?.model || "", gear: rawGear, kind, prompt: nextPrompt };
    const routing = strikes >= 2 ? ModelTierExecutionHelper.escalateOneTier(spec, { ...rOpts, steps: strikes - 1 }) : ModelTierExecutionHelper.resolveBatchRouting(spec, rOpts);
    const shouldTag = Boolean(nextPrompt.trim() && (routing.gear === "XHIGH" || routing.escalated || routing.fallbackApplied || spec.tier || spec.model || GemxConfig.GEAR_PREFIX_RE.test(nextPrompt)));
    return { ...routing, prompt: shouldTag ? ModelTierExecutionHelper.applyGearTagToPrompt(nextPrompt, routing.gear) : nextPrompt };
  }

  static _prunePriorBatchInputSpecs(plan, batch, fileSpecs = []) {
    return SprintCorpusWaveHydrator.prunePriorBatchInputSpecs(plan, batch, fileSpecs);
  }

  static async _hydratePerBatchInputs(ctrl, batch, sprintId, rawLedger, mergedSpecs, provenance, opts = {}) {
    const attachedLow = SprintBatchHydrator._collectAttachedLow(mergedSpecs, rawLedger, Boolean(opts.ignoreActiveBaseHashes));
    const pendingInputs = SprintCorpusWaveHydrator.filterPendingBatchInputs(batch, { attachedLow, mergedSpecs, rawLedger });
    if (pendingInputs.length === 0) return { specs: mergedSpecs, changed: false };
    const packName = SprintBatchHydrator.formatHydratePackName(sprintId, `${batch?.id || "b"}_in`);
    const hyd = await SprintCorpusWaveHydrator.hydrateBatchInputSpecs(
      { ...batch, input_files: pendingInputs, context_files: undefined },
      { sprintId, bridge: ctrl.bridge, existingFileSpecs: mergedSpecs, provenance, opts: { packName } }
    );
    if (!hyd.changed || hyd.fileSpecs.length === 0) return { specs: mergedSpecs, changed: false };
    const registered = SprintBatchHydrator.registerHydratedSpecs(hyd.fileSpecs, { injector: ctrl.injector || null, compactionGuard: ctrl.compactionGuard || null });
    return { specs: SprintBatchHydrator._mergeUniqueFileSpecs(mergedSpecs, registered), changed: true };
  }

  static async _hydrateBatchOrRetryInternal(ctrl, stepSpec, provenance = {}, opts = {}) {
    if (!ctrl || !stepSpec) return stepSpec;
    const streamDrops = SprintBatchHydrator._resolveConsecutiveStreamDrops(ctrl, stepSpec, provenance, opts);
    const scope = String(provenance?.chatScope || provenance?.chat_scope || ctrl?.pathScopeGetter?.() || "").trim();
    const batch = opts.batch || stepSpec.batch || ctrl.getCurrentBatch?.();
    let nextPrompt = typeof stepSpec.prompt === "string" ? stepSpec.prompt : "", promptUpdated = false;
    const tierRoute = SprintBatchHydrator._resolveStepTierRouting(ctrl, batch, stepSpec, nextPrompt, opts);
    if (tierRoute && tierRoute.prompt !== nextPrompt) { nextPrompt = tierRoute.prompt; promptUpdated = true; }
    const tierFields = tierRoute ? { tier: tierRoute.tier, model: tierRoute.model, modelSlug: tierRoute.modelSlug, gear: tierRoute.gear, ...(tierRoute.escalated ? { escalated: true } : {}), ...(tierRoute.fallbackApplied ? { fallbackApplied: true } : {}), ...(tierRoute.kvAffinityApplied ? { kvAffinityApplied: true, recommendFreshChat: tierRoute.recommendFreshChat } : {}) } : null;
    if (!batch) {
      const pOnly = SprintBatchHydrator._injectStreamDropAdvisory(nextPrompt, streamDrops, "", scope);
      if (pOnly !== nextPrompt) { nextPrompt = pOnly; promptUpdated = true; }
      return !tierFields && !promptUpdated ? stepSpec : { ...stepSpec, ...(tierFields || {}), ...(promptUpdated ? { prompt: nextPrompt } : {}) };
    }
    if (tierRoute) SprintBatchTableView.recordBatchRouting(ctrl, batch.id, tierRoute);
    const plan = ctrl.state?.plan || null, sprintId = String(plan?.sprint_id || provenance?.sprintId || "").trim();
    ctrl.readController?.setActiveSprintScope?.(sprintId, String(batch.id || ""));
    const rawSearchPrompt = nextPrompt, effGear = tierRoute?.gear || stepSpec.gear || batch.gear || "";
    const rawLedger = opts.ledgerOverride !== undefined ? opts.ledgerOverride : (ctrl.getLedger?.() || null);
    const origSpecs = Array.isArray(stepSpec.fileSpecs) ? stepSpec.fileSpecs : [];
    let pfFiles = [], pfData = null;
    if (!stepSpec.skipPreflight && !opts.skipPreflight && nextPrompt.trim() && batch.expected_files?.length > 0 && typeof ctrl.bridge?.batchPreflight === "function") {
      try {
        const activeKv = SprintHydrationSlicePlanner.collectActiveKvPaths(rawLedger, origSpecs);
        const pfRes = await ctrl.bridge.batchPreflight({ batchId: batch.id || "", gear: effGear, files: batch.expected_files, targetProjects: plan?.target_projects || undefined, prompt: batch.prompt || "", title: batch.title || batch.name || "", active_kv_files: activeKv, ...(scope && !provenance?.chatScope && !provenance?.chat_scope ? { chatScope: scope } : {}), ...provenance, consecutive_stream_drops: streamDrops });
        if (pfRes?.ok && pfRes.data) { pfData = pfRes.data; if (Array.isArray(pfRes.data.files)) pfFiles = pfRes.data.files; }
        const mergedPrompt = pfData?.contract_markdown ? SprintBatchHydrator.injectPreBatchContract(nextPrompt, String(pfData.contract_markdown)) : nextPrompt;
        if (mergedPrompt !== nextPrompt) { nextPrompt = mergedPrompt; promptUpdated = true; }
      } catch (_) {}
    }
    const dropPrompt = SprintBatchHydrator._injectStreamDropAdvisory(nextPrompt, streamDrops, batch.id || "", scope);
    if (dropPrompt !== nextPrompt) { nextPrompt = dropPrompt; promptUpdated = true; }
    const hasBatchInputs = Boolean(batch.input_files?.length || batch.context_files?.length);
    if (typeof ctrl.bridge?.packFiles !== "function" && typeof ctrl.bridge?.readFiles !== "function" && !(hasBatchInputs && typeof ctrl.bridge?.fetchRawFile === "function")) {
      return !tierFields && !promptUpdated ? stepSpec : { ...stepSpec, ...(tierFields || {}), ...(promptUpdated ? { prompt: nextPrompt } : {}) };
    }
    let workspaceFiles = ctrl.getWorkspaceFiles?.() || ctrl.injector?.workspaceFiles || [];
    if ((!Array.isArray(workspaceFiles) || workspaceFiles.length === 0) && typeof ctrl.bridge?.listWorkspaceFiles === "function") {
      try {
        const lsRes = await ctrl.bridge.listWorkspaceFiles();
        if (lsRes?.ok && Array.isArray(lsRes.data?.files)) { workspaceFiles = lsRes.data.files; ctrl.injector?.setWorkspaceFiles?.(workspaceFiles); }
      } catch (_) {}
    }
    const priorBatchFiles = opts.priorBatchFiles || plan?.priorBatchFiles || plan?.prior_batch_files || [];
    let mergedSpecs = SprintBatchHydrator._prunePriorBatchInputSpecs(plan, batch, origSpecs), specsUpdated = mergedSpecs.length !== origSpecs.length;
    if (hasBatchInputs) {
      const inRes = await SprintBatchHydrator._hydratePerBatchInputs(ctrl, batch, sprintId, rawLedger, mergedSpecs, provenance, opts);
      if (inRes.changed) { mergedSpecs = inRes.specs; specsUpdated = true; }
    }
    const packFiles = async (files, sfx = "", isReadOnly = false) => {
      const packRes = await ctrl.bridge.packFiles({ files, mode: "pack", packName: SprintBatchHydrator.formatHydratePackName(sprintId, `${batch.id || "b"}${sfx}`), ...provenance });
      if (!packRes?.ok || !packRes.data?.file_specs?.length) return false;
      const linesMap = SprintEntropyBatchAdvisor.buildLineCountLookup(pfFiles, workspaceFiles, packRes.data.file_specs);
      const rawSpecs = SprintEntropyBatchAdvisor.stampHydratedSpecs(packRes.data.file_specs, linesMap);
      const tagged = isReadOnly ? rawSpecs.map((sp) => ({ ...sp, read_only: true, readOnly: true })) : rawSpecs;
      const blobSpecs = await SprintCorpusWaveHydrator.hydrateSpecsForTransport(tagged, ctrl.bridge);
      mergedSpecs = SprintBatchHydrator._mergeUniqueFileSpecs(mergedSpecs, SprintBatchHydrator.registerHydratedSpecs(blobSpecs, { injector: ctrl.injector || null, compactionGuard: ctrl.compactionGuard || null }));
      return true;
    };
    if (typeof ctrl.bridge?.packFiles === "function") {
      const filesToPack = SprintBatchHydrator.collectMissingBatchFiles(batch, { ledger: rawLedger, workspaceFiles, preflightFiles: pfFiles, targetProjects: plan?.target_projects || [], promptText: rawSearchPrompt, existingFileSpecs: mergedSpecs, priorBatchFiles, maxPackBytes: stepSpec.maxPackBytes ?? opts.maxPackBytes ?? SprintBatchHydrator.MAX_HYDRATE_PACK_BYTES, maxSingleFileBytes: stepSpec.maxSingleFileBytes ?? opts.maxSingleFileBytes ?? SprintBatchHydrator.MAX_FULL_HYDRATE_FILE_BYTES, ignoreActiveBaseHashes: Boolean(opts.ignoreActiveBaseHashes) });
      try {
        if (filesToPack.length > 0 && (await packFiles(filesToPack))) specsUpdated = true;
        const idx = SprintBatchHydrator._indexWorkspaceBytes(workspaceFiles, pfFiles), attLow = SprintBatchHydrator._collectAttachedLow(mergedSpecs, rawLedger, Boolean(opts.ignoreActiveBaseHashes));
        const hFiles = filesToPack.length > 0 ? SprintHydrationSlicePlanner.discoverImportedHarnessFiles({ fileSpecs: mergedSpecs, existingOnDiskLow: idx.existingOnDiskLow, bytesByLow: idx.bytesByLow, canonicalByLow: idx.canonicalByLow, attachedLow: attLow }) : [];
        if (hFiles.length > 0 && (await packFiles(hFiles, "_h"))) specsUpdated = true;
        const roAttLow = SprintBatchHydrator._collectAttachedLow(mergedSpecs, rawLedger, Boolean(opts.ignoreActiveBaseHashes));
        const roFiles = SprintHydrationSlicePlanner.collectReadOnlyPromptFiles(batch, { preflightData: pfData, ...idx, attachedLow: roAttLow });
        if (roFiles.length > 0 && (await packFiles(roFiles, "_ro", true))) specsUpdated = true;
      } catch (_) {}
    }
    const sliceRes = await SprintBatchHydrator._hydrateMonolithSlices(ctrl, batch, rawSearchPrompt, pfFiles, pfData, workspaceFiles, rawLedger, mergedSpecs, nextPrompt, provenance, opts);
    if (sliceRes.changed) {
      if (sliceRes.specs !== mergedSpecs) { mergedSpecs = sliceRes.specs; specsUpdated = true; }
      if (sliceRes.prompt !== nextPrompt) { nextPrompt = sliceRes.prompt; promptUpdated = true; }
    }
    return !tierFields && !promptUpdated && !specsUpdated ? stepSpec : { ...stepSpec, ...(tierFields || {}), ...(promptUpdated ? { prompt: nextPrompt } : {}), ...(specsUpdated ? { fileSpecs: mergedSpecs } : {}) };
  }

  /** Packs unattached expected_files (<= 180 KB) and injects the Pre-Batch Mechanical Contract. */
  static async hydrateBatchStepSpec(ctrl, stepSpec, provenance = {}) {
    return await SprintBatchHydrator._hydrateBatchOrRetryInternal(ctrl, stepSpec, provenance);
  }

  /** Re-hydrates unattached expected_files (<= 180 KB) for Batch-1, split_current, or aborted/HARD-STOP retries. */
  static async hydrateRetryStepSpec(ctrl, stepSpec, provenance = {}, opts = {}) {
    if (!ctrl || !stepSpec) return stepSpec;
    const rawLedger = ctrl.getLedger?.() || null;
    const turns = ctrl.getTurns?.() || null;
    const retryLedger = rawLedger && typeof rawLedger === "object"
      ? { ...rawLedger, activeBaseHashes: {}, kvFiles: SprintBatchHydrator._filterCleanKvFilesForRetry(rawLedger.kvFiles, turns) }
      : null;
    return await SprintBatchHydrator._hydrateBatchOrRetryInternal(ctrl, stepSpec, provenance, { ...opts, ledgerOverride: retryLedger, ignoreActiveBaseHashes: true });
  }

  /** Extracts normalized target paths touched by a Mode B FILE or PATCH block. */
  static extractBlockTargetPaths(block = null) {
    if (!block || typeof block !== "object") return [];
    const seen = new Set(), out = [];
    for (const p of [...(Array.isArray(block.filePaths) ? block.filePaths : []), ...(Array.isArray(block.patchPaths) ? block.patchPaths : [])]) {
      const clean = SprintBatchHydrator.normalizeRelPath(p), low = clean.toLowerCase();
      if (clean && !seen.has(low)) { seen.add(low); out.push(clean); }
    }
    return out;
  }

  /** Partitions settled unapplied blocks into fresh replayable items vs stale superseded blocks. */
  static partitionUnappliedBlocks(turns = [], { minTurn = 0, lastProcessedTurnNumber = 0, lastProcessedTurnSig = "", startHereWatermarkTurn = 0, skippedBlockIds = null, verifiedRels = [], hasAppliedFn = null, quarantinedIds = null, pendingQuarantineBlockId = null, inFinalAllGate = false, awaitingInitialStageCommit = false } = {}) {
    const turnList = Array.isArray(turns) ? turns : [];
    const verifiedLow = new Set((verifiedRels || []).map((p) => SprintBatchHydrator.normalizeRelPath(p).toLowerCase()).filter(Boolean));
    const skippedSet = skippedBlockIds instanceof Set ? skippedBlockIds : (Array.isArray(skippedBlockIds) ? new Set(skippedBlockIds) : null);
    const newestAppliedIdxByRel = new Map(), newestFullFileIdxByRel = new Map();
    const candidates = [];
    let maxDomTurn = 0;

    for (let idx = 0; idx < turnList.length; idx += 1) {
      const turn = turnList[idx], tNum = Number(turn?.turnNumber) || 0;
      if (tNum > maxDomTurn) maxDomTurn = tNum;
      const isLatestSettled = SprintTurnWatermarkGuard.isNewestSettledTurn(turnList, idx, { inFinalAllGate });
      const bypassMinTurn = SprintTurnWatermarkGuard.shouldBypassWatermark(turnList, idx, {
        minTurn, lastProcessedTurnNumber, lastProcessedTurnSig, startHereWatermarkTurn, skippedBlockIds: skippedSet, inFinalAllGate, awaitingInitialStageCommit,
      });
      if (!turn || turn.isStreaming || (!bypassMinTurn && tNum <= minTurn)) continue;
      const turnFailed = Boolean(
        turn.explicitError || turn.explicitErrorText || turn.hasExplicitError ||
        turn.aborted || turn.isAborted || turn.streamError || turn.hasUnclosedFence ||
        turn.failureVerdict?.isFailed || turn.telemetry?.compacted
      );
      for (const blk of turn.captureBlocks || []) {
        if (!blk || !blk.isCaptureBlock || blk.allTagsClosed === false) continue;
        if (blk.isSprintOnlyBlock || blk.isReadOnlyDiscoveryBlock || blk.isProbeBlock) continue;
        const ch = Array.isArray(blk.channels) ? blk.channels : [];
        if (!(ch.includes("FILE") || ch.includes("PATCH") || ch.includes("SPRINT_UPDATE") || blk.hasSprintUpdateBlock)) continue;
        const normFiles = SprintBatchHydrator.extractBlockTargetPaths(blk);
        const alreadyApplied = Boolean(typeof hasAppliedFn === "function" && hasAppliedFn(blk.blockId));
        const isHealthy = !blk.hasIncompletePart && !blk.quarantined && !quarantinedIds?.has?.(blk.blockId);
        if (alreadyApplied && isHealthy) {
          for (const nf of normFiles) {
            const low = nf.toLowerCase();
            newestAppliedIdxByRel.set(low, Math.max(newestAppliedIdxByRel.get(low) ?? -1, idx));
          }
        } else if (!turnFailed && isHealthy && ch.includes("FILE")) {
          const patchLow = new Set((Array.isArray(blk.patchPaths) ? blk.patchPaths : []).map((p) => SprintBatchHydrator.normalizeRelPath(p).toLowerCase()).filter(Boolean));
          for (const fp of Array.isArray(blk.filePaths) ? blk.filePaths : []) {
            const low = SprintBatchHydrator.normalizeRelPath(fp).toLowerCase();
            if (low && !patchLow.has(low)) newestFullFileIdxByRel.set(low, Math.max(newestFullFileIdxByRel.get(low) ?? -1, idx));
          }
        }
        if (alreadyApplied || skippedSet?.has?.(blk.blockId) || quarantinedIds?.has?.(blk.blockId) || (pendingQuarantineBlockId && blk.blockId === pendingQuarantineBlockId)) continue;
        candidates.push({ turnNumber: tNum, turnIndex: idx, isLatestSettled, block: blk, normFiles, turnFailed });
      }
    }

    const fresh = [], stale = [];
    for (const item of candidates) {
      const verdict = SprintTurnWatermarkGuard.classifyHistoricalCandidate(item, {
        turnCount: turnList.length, maxDomTurn, newestAppliedIdxByRel, newestFullFileIdxByRel, verifiedLow, inFinalAllGate,
      });
      if (verdict.isStale) {
        stale.push({ ...item, staleReason: verdict.staleReason, supersededByApplied: Boolean(verdict.supersededByApplied) });
      } else {
        fresh.push(item);
      }
    }
    return { fresh, stale };
  }

  /** Marks stale superseded historical blocks resolved on SprintController. */
  static resolveSupersededBlocks(ctrl, staleItems = []) {
    if (!ctrl || !Array.isArray(staleItems) || staleItems.length === 0) return 0;
    let resolvedCount = 0;
    for (const item of staleItems) {
      const block = item?.staleReason === "overwritten_by_newer_file" ? null : item?.block;
      if (!block?.blockId) continue;
      ctrl.appliedBlockIds?.add?.(block.blockId);
      ctrl.onBlockStateUpdate?.(block.blockId, { busy: false, conflict: false, quarantined: false, badgeText: SprintTurnWatermarkGuard.formatStaleBlockBadge(item), badgeTone: "info" });
      resolvedCount += 1;
    }
    if (resolvedCount > 0 && ctrl.state && ctrl.appliedBlockIds instanceof Set) {
      ctrl.state.appliedBlockIds = Array.from(ctrl.appliedBlockIds).slice(-250);
      ctrl._persistState?.();
    }
    return resolvedCount;
  }

  /** Evaluate controller unapplied blocks and resolve stale historical items. */
  static evaluateControllerUnappliedBlocks(ctrl, turns = null) {
    if (!ctrl || !ctrl.hasPlan?.()) return false;
    const st = String(ctrl.state?.status || ""), inStage4 = Boolean(ctrl.state?.inFinalAllGate || st === "AWAITING_MANUAL_ACTIONS" || st === "COMPLETED");
    const minTurn = Math.max(Number(ctrl.state?.batchStartTurnNumber) || 0, Number(ctrl.state?.manifestTurnNumber) || 0);
    const inRepair = Boolean(ctrl.state?.inTestRepair || ctrl.state?.inQuarantineRepair || (Number(ctrl.state?.testRepairAttempts) || 0) > 0 || (Number(ctrl.state?.syntaxRepairAttempts) || 0) > 0);
    const list = Array.isArray(turns) ? turns : ctrl.getTurns?.() || [];
    const { fresh, stale } = SprintBatchHydrator.partitionUnappliedBlocks(list, {
      minTurn, lastProcessedTurnNumber: Number(ctrl.state?.lastProcessedTurnNumber) || 0,
      lastProcessedTurnSig: String(ctrl.state?.lastProcessedTurnSig || ""),
      startHereWatermarkTurn: Number(ctrl.state?.startHereWatermarkTurn) || 0,
      skippedBlockIds: ctrl.state?.skippedHistoricalBlockIds,
      verifiedRels: inRepair ? [] : ctrl.state?.verifiedBatchFiles || [],
      hasAppliedFn: (bid) => Boolean(ctrl._hasBlockApplied?.(bid)),
      quarantinedIds: ctrl._quarantinedBlockIds instanceof Set ? ctrl._quarantinedBlockIds : null,
      pendingQuarantineBlockId: ctrl.state?.inQuarantineRepair ? ctrl.state?.pendingBlockId : null,
      inFinalAllGate: inStage4, awaitingInitialStageCommit: Boolean(ctrl._awaitingInitialStageCommit),
    });
    if (stale.length > 0) SprintBatchHydrator.resolveSupersededBlocks(ctrl, stale);
    return !inStage4 && fresh.length > 0;
  }

  /** Resolve and invoke SprintController's WAIT_STREAM waiter via Reflect.apply. */
  static async invokeWaitStreamStep(ctrl, step = {}, runId = 0) {
    const proto = ctrl ? Object.getPrototypeOf(ctrl) : null;
    let spec = proto ? WAIT_STREAM_METHOD_CACHE.get(proto) : null;
    if (!spec && proto) {
      const skip = new Set(["constructor", "_executeLoopSteps", "_createRunScopedProxy", "_launchDriver", "_sendStageAndSubmit", "_retryStageWhileEditorBusy"]);
      const entries = Object.getOwnPropertyNames(proto)
        .filter((k) => k.startsWith("_") && !skip.has(k))
        .map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)?.value])
        .filter(([, fn]) => typeof fn === "function")
        .map(([k, fn]) => [k, Function.prototype.toString.call(fn)]);
      let name = entries.find(([, s]) => s.includes("quiescenceMs") || (s.includes("INTERRUPTED") && s.includes("QUOTA_ERROR")))?.[0] || null;
      for (let g = 0; name && g < 4; g += 1) {
        const caller = entries.find(([k, s]) => k !== name && s.includes(`this.${name}(`))?.[0];
        if (!caller) break;
        name = caller;
      }
      const src = entries.find(([k]) => k === name)?.[1] || "", pStart = src.indexOf("(");
      let depth = 0, pEnd = -1;
      for (let i = pStart; pStart >= 0 && i < src.length; i += 1) {
        if (src[i] === "(") depth += 1;
        else if (src[i] === ")" && --depth === 0) { pEnd = i; break; }
      }
      const inner = pEnd > pStart ? src.slice(pStart + 1, pEnd).trim() : "";
      const params = !inner ? [] : inner.startsWith("{") ? ["{step}"] : inner.split(",").map((p) => p.trim().split("=")[0].trim());
      spec = { name, params };
      if (name) WAIT_STREAM_METHOD_CACHE.set(proto, spec);
    }
    const waiterFn = spec?.name ? ctrl[spec.name] : null;
    if (typeof waiterFn !== "function") throw new Error("SprintController stream-settlement method unavailable.");
    const args = spec.params.length === 0
      ? [step.baseline, step.outboundCtx, runId]
      : spec.params.map((p, i) => (p === "{step}" || /^step$/i.test(p) ? step : /run|epoch/i.test(p) ? runId : /ctx|outbound/i.test(p) ? step.outboundCtx : i === 0 ? step.baseline : step.outboundCtx));
    return await Reflect.apply(waiterFn, ctrl, args);
  }
}
