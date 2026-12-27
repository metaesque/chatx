/** Calibrates 80-90% entropy batch budgets, K-leaf splits, & [OO-HEADROOM] headers. */

import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { SprintManifestValidator } from "../core/sprint/SprintManifestValidator.js";
import { SprintUpdateNormalizer } from "../core/sprint/SprintUpdateNormalizer.js";

const CODE_EXT_RE = /\.(?:py|js|mjs|cjs)$/i;
const PACK_BANNER_RE = /^(={40,}\nFILE:\s+)(\S+)(\s+\()([\d,]+)(\s+lines,\s+[\d,]+\s+bytes\))([ \t]*\n={40,})$/gm;
const SLICE_HDR_RE = /^(####\s+)([^\s(#]+)(#[^\s(]+)?(\s+\([^)\n]+\))([ \t]*)$/gm;

/** Wraps read-only common sprint validators with entropy sizing, K-leaf checks, and headroom stamps. */
export class SprintEntropyBatchAdvisor {
  static MAX_OO_LINES = 750;
  static PATCH_THRESHOLD_BYTES = 12288;
  static STREAM_DROP_THRESHOLD = 2;

  /** Returns true when rawPath ends in .py, .js, .mjs, or .cjs (ignoring #Symbol suffixes). */
  static supportsHeadroomHeader(rawPath = "") {
    const clean = String(rawPath || "").split("#", 1)[0].trim();
    return CODE_EXT_RE.test(clean);
  }

  /** Formats '[OO-HEADROOM: {current} / 750L (...)]' or FROZEN MONOLITH at >=750 lines. */
  static formatHeadroomTag(currentLines = 0, maxLines = SprintEntropyBatchAdvisor.MAX_OO_LINES) {
    const cur = Math.max(0, Math.trunc(Number(currentLines) || 0));
    const cap = Math.max(1, Math.trunc(Number(maxLines) || 750));
    if (cur >= cap) {
      return `[OO-HEADROOM: ${cur} / ${cap}L (+0 max net lines -- FROZEN MONOLITH)]`;
    }
    return `[OO-HEADROOM: ${cur} / ${cap}L (+${cap - cur} max net lines)]`;
  }

  /** Resolves the 6-file or 8-file config-weighted ceiling via read-only SprintManifestValidator. */
  static resolveValidatorFileCap(relPaths = []) {
    const list = (Array.isArray(relPaths) ? relPaths : []).map((p) =>
      SprintManifestValidator.normalizeRelPath(p)
    );
    const probe = list.length > 0 ? list : ["tasks/lib/placeholder.py"];
    return SprintManifestValidator.checkExpectedFilesCap(probe, "batch").cap;
  }

  /** Estimates visible Mode B output bytes for one inspected or workspace file descriptor. */
  static estimateEntryOutputBytes(entry = {}) {
    const rel = String(entry.rel_path || entry.path || "").toLowerCase();
    const exists = entry.exists !== false;
    const lines = Math.max(0, Math.trunc(Number(entry.lines) || 0));
    const bytes = Math.max(0, Math.trunc(Number(entry.bytes ?? entry.size_bytes) || 0));
    const isCfg = SprintManifestValidator.CONFIG_DOC_EXTS.some((ext) => rel.endsWith(ext));
    const isPatch = Boolean(
      entry.mandatory_patch || entry.mode === "PATCH" || (exists && !isCfg && bytes >= 12288)
    );
    if (!exists) return isCfg ? 2600 : /\/tests\//.test(`/${rel}`) ? 5200 : 6800;
    if (isPatch) return Math.min(7200, Math.max(2800, 2200 + lines * 5));
    if (isCfg) return Math.min(5000, Math.max(1800, bytes || 2400));
    return Math.min(9500, Math.max(3600, bytes || lines * 36));
  }

  /** Calibrates 80-90% turn-capacity visible KB and file-count targets by task entropy. */
  static calibrateBatch(fileEntries = [], { gear = "MED", consecutiveStreamDrops = 0 } = {}) {
    const entries = Array.isArray(fileEntries) ? fileEntries : [];
    const normGear = SprintManifestValidator.normalizeGear(gear, "MED") || "MED";
    const drops = Math.max(0, Math.trunc(Number(consecutiveStreamDrops) || 0));
    const rels = entries.map((e) => String(e?.rel_path || e?.path || ""));
    const validatorCap = SprintEntropyBatchAdvisor.resolveValidatorFileCap(rels);
    let newCode = 0, fileModeCode = 0, monoliths = 0;
    for (const e of entries) {
      const rel = String(e?.rel_path || e?.path || "");
      const isCode = SprintEntropyBatchAdvisor.supportsHeadroomHeader(rel);
      const isTest = /\/tests\//.test(`/${rel}`);
      const bytes = Math.max(0, Number(e?.bytes) || 0);
      if (isCode && !isTest && e?.exists === false) newCode += 1;
      else if (isCode && !isTest && (e?.mode === "FILE" || (e?.exists !== false && bytes > 0 && bytes < 12288))) {
        fileModeCode += 1;
      }
      if (e?.oo_tier === "legacy_monolith" || Number(e?.lines) >= 750) monoliths += 1;
    }
    const isComplex = newCode > 0 || fileModeCode > 0 || (monoliths >= 2 && entries.length > 4);
    const entropyTier = isComplex ? "complex_file" : "mechanical_patch";
    const steppedDown = drops >= SprintEntropyBatchAdvisor.STREAM_DROP_THRESHOLD;
    let targetMinKb = 18, targetMaxKb = 28, minFiles = 5, maxFiles = validatorCap;
    if (steppedDown) {
      targetMinKb = 12; targetMaxKb = 15; minFiles = 2; maxFiles = Math.min(3, validatorCap);
    } else if (entropyTier === "mechanical_patch") {
      targetMinKb = normGear === "HIGH" ? 16 : 18;
      targetMaxKb = normGear === "HIGH" ? 24 : 28;
      minFiles = normGear === "HIGH" ? 4 : 5;
      maxFiles = Math.min(normGear === "HIGH" ? 6 : validatorCap, validatorCap);
    } else {
      targetMinKb = normGear === "HIGH" ? 18 : 20;
      targetMaxKb = normGear === "HIGH" ? 24 : 30;
      minFiles = 2; maxFiles = Math.min(4, validatorCap);
    }
    const estimatedOutputBytes = entries.reduce(
      (acc, e) => acc + SprintEntropyBatchAdvisor.estimateEntryOutputBytes(e), 0
    );
    return {
      entropyTier, gear: normGear,
      turnCapacityTarget: steppedDown ? "step_down_error_stream" : "80-90%",
      steppedDown, consecutiveStreamDrops: drops, validatorFileCap: validatorCap,
      recommendedMinFiles: minFiles, recommendedMaxFiles: maxFiles,
      targetMinKb, targetMaxKb, targetMaxBytes: targetMaxKb * 1024, estimatedOutputBytes,
    };
  }

  /** Partitions active batch entries into K right-sized leaf batches in one shot. */
  static partitionKLeafBatches(fileEntries = [], opts = {}) {
    const entries = (Array.isArray(fileEntries) ? fileEntries : []).filter(Boolean);
    const baseId = String(opts.batchId || "B1").trim() || "B1";
    const profile = SprintEntropyBatchAdvisor.calibrateBatch(entries, opts);
    if (entries.length === 0) return { needsSplit: false, leafCount: 0, leaves: [], profile };
    const byLow = new Map(entries.map((e) => [String(e.rel_path || "").toLowerCase(), e]));
    const used = new Set(), units = [];
    for (const e of entries) {
      const rel = SprintManifestValidator.normalizeRelPath(e.rel_path || "");
      const low = rel.toLowerCase();
      if (!rel || used.has(low)) continue;
      used.add(low);
      const mirror = SprintUpdateNormalizer.deriveTestMirrorPath(
        rel, SprintManifestValidator.isSafeRelPath, SprintManifestValidator.normalizeRelPath
      );
      const mLow = mirror ? mirror.toLowerCase() : "";
      if (mLow && byLow.has(mLow) && !used.has(mLow)) {
        used.add(mLow);
        units.push([e, byLow.get(mLow)]);
      } else units.push([e]);
    }
    const groups = [];
    let cur = [], curBytes = 0;
    for (const unit of units) {
      const uBytes = unit.reduce((s, e) => s + SprintEntropyBatchAdvisor.estimateEntryOutputBytes(e), 0);
      const candRels = [...cur, ...unit].map((e) => String(e.rel_path || ""));
      const cap = Math.min(profile.recommendedMaxFiles, SprintEntropyBatchAdvisor.resolveValidatorFileCap(candRels));
      if (cur.length > 0 && (candRels.length > cap || curBytes + uBytes > profile.targetMaxBytes)) {
        groups.push(cur); cur = [...unit]; curBytes = uBytes;
      } else {
        cur.push(...unit); curBytes += uBytes;
      }
    }
    if (cur.length > 0) groups.push(cur);
    const leaves = groups.map((grp, idx) => {
      const sfx = String.fromCharCode(65 + (idx % 26)) + (idx >= 26 ? String(Math.trunc(idx / 26)) : "");
      return {
        id: baseId.slice(0, Math.max(1, 24 - sfx.length)) + sfx,
        expected_files: grp.map((e) => SprintManifestValidator.normalizeRelPath(e.rel_path || "")),
        estimatedOutputBytes: grp.reduce((s, e) => s + SprintEntropyBatchAdvisor.estimateEntryOutputBytes(e), 0),
        verifiedTotalLines: grp.reduce((s, e) => s + Math.max(0, Number(e.lines) || 0), 0),
      };
    });
    return { needsSplit: leaves.length >= 2, leafCount: leaves.length, leaves, profile };
  }

  /** Validates a split_current update via common normalizers and rejects degenerate 2-way tails. */
  static validateSingleShotSplit(rawUpdate = {}, fileEntries = [], opts = {}) {
    const baseRes = SprintManifestValidator.validateUpdate(rawUpdate);
    if (!baseRes.ok) return { ok: false, degenerateTwoWay: false, error: baseRes.error, update: null };
    const upd = baseRes.update;
    if (upd.op !== "split_current" || upd.insert_batches.length !== 1) {
      return { ok: true, degenerateTwoWay: false, kLeafCount: 1 + (upd.insert_batches?.length || 0), update: upd };
    }
    const byLow = new Map(
      (Array.isArray(fileEntries) ? fileEntries : []).map((e) => [
        SprintManifestValidator.normalizeRelPath(e?.rel_path || "").toLowerCase(), e,
      ])
    );
    const resolveEntry = (rel) =>
      byLow.get(rel.toLowerCase()) || { rel_path: rel, exists: false, lines: 0, bytes: 0, mode: "FILE" };
    const tail = upd.insert_batches[0];
    const tailEntries = tail.expected_files.map(resolveEntry);
    const tailPlan = SprintEntropyBatchAdvisor.partitionKLeafBatches(tailEntries, {
      batchId: tail.id, gear: tail.gear || opts.gear || "MED",
      consecutiveStreamDrops: opts.consecutiveStreamDrops || 0,
    });
    const overTail =
      tailPlan.needsSplit &&
      ((tailPlan.profile.entropyTier === "complex_file" && tail.expected_files.length > 4) ||
        tailPlan.profile.estimatedOutputBytes > Math.trunc(tailPlan.profile.targetMaxBytes * 1.15));
    if (!overTail) return { ok: true, degenerateTwoWay: false, kLeafCount: 2, update: upd };
    const allEntries = [...upd.current_batch.expected_files.map(resolveEntry), ...tailEntries];
    const fullPlan = SprintEntropyBatchAdvisor.partitionKLeafBatches(allEntries, {
      batchId: upd.current_batch.id, gear: tail.gear || opts.gear || "MED",
    });
    return {
      ok: false, degenerateTwoWay: true, kLeafCount: fullPlan.leafCount,
      recommendedLeaves: fullPlan.leaves, update: null,
      error:
        `Degenerate 2-way split_current leaves oversized tail '${tail.id}' (${tail.expected_files.length} files); ` +
        `partition into K=${Math.max(3, fullPlan.leafCount)} leaf batches in ONE shot.`,
    };
  }

  /** Injects >=2 consecutive ERROR_STREAM step-down advisory via catalog. */
  static injectStreamDropAdvisory(promptText = "", drops = 0, batchId = "", chatScope = "") {
    const base = String(promptText || ""), count = Math.trunc(Number(drops) || 0);
    if (!base.trim() || count < 2 || base.includes("CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT")) {
      return base;
    }
    const cleanScope = String(chatScope || "").replace(/\x60/g, "").trim();
    const cleanBid = String(batchId || "").replace(/\x60/g, "").trim();
    const where = (cleanScope ? ` on ${cleanScope}` : "") + (cleanBid ? ` for batch ${cleanBid}` : "");
    const rawSec = PromptCatalog.renderSection(
      "sprint_prebatch_contract",
      "Stream-Drop Step-Down Advisory",
      { CONSECUTIVE_DROPS: count, BATCH_ID: cleanBid || "current" }
    )
      .replace(/^-\s*/, "")
      .replace(/\x60/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const line =
      `- Advisory: CONSECUTIVE_STREAM_DROP_MICRO_BATCH_SPLIT (${count} consecutive ERROR_STREAM cutoffs${where}, <= 15 KB): ` +
      rawSec;
    const gateIdx = base.indexOf("\n### PRE-EMIT MECHANICAL GATE CHECKLIST");
    if (gateIdx !== -1) return `${base.slice(0, gateIdx)}\n${line}\n${base.slice(gateIdx)}`;
    const kvIdx = base.search(/\n\[WMC-KV\b/);
    return kvIdx !== -1 ? `${base.slice(0, kvIdx)}\n\n${line}${base.slice(kvIdx)}` : `${base.trimEnd()}\n\n${line}`;
  }

  /** Builds a lowercase rel_path -> line-count map across preflight files, workspace files, and specs. */
  static buildLineCountLookup(preflightFiles = [], workspaceFiles = [], fileSpecs = []) {
    const linesByLow = new Map();
    const record = (rel, lines) => {
      const clean = SprintManifestValidator.normalizeRelPath(rel || "").split("#", 1)[0].toLowerCase();
      const cnt = Math.trunc(Number(lines) || 0);
      if (clean && cnt > 0) linesByLow.set(clean, cnt);
    };
    for (const wf of Array.isArray(workspaceFiles) ? workspaceFiles : []) {
      record(wf?.rel_path || wf?.path, wf?.lines);
      for (const mf of wf?.manifest_files || []) record(mf?.rel_path, mf?.lines);
    }
    for (const sp of Array.isArray(fileSpecs) ? fileSpecs : []) {
      if (!sp?.packed) record(sp?.rel_path, sp?.lines);
      for (const mf of sp?.manifest_files || []) if (!mf?.is_slice) record(mf?.rel_path, mf?.lines);
    }
    for (const pf of Array.isArray(preflightFiles) ? preflightFiles : []) {
      if (pf?.exists !== false) record(pf?.rel_path, pf?.lines);
    }
    return linesByLow;
  }

  /** Stamps [OO-HEADROOM] onto .py/.js/.mjs/.cjs pack banners and inline slice headers. */
  static stampHydratedTextHeaders(rawText = "", linesByLow = null) {
    const text = String(rawText || "");
    if (!text) return text;
    let out = text.replace(PACK_BANNER_RE, (full, p1, rel, p3, lnStr, p5, p6) => {
      if (!SprintEntropyBatchAdvisor.supportsHeadroomHeader(rel) || full.includes("[OO-HEADROOM:")) return full;
      const lines = parseInt(String(lnStr).replace(/,/g, ""), 10) || 0;
      const tag = SprintEntropyBatchAdvisor.formatHeadroomTag(lines);
      return `${p1}${rel}${p3}${lnStr}${p5} ${tag}${p6}`;
    });
    if (!(linesByLow instanceof Map) || linesByLow.size === 0) return out;
    out = out.replace(SLICE_HDR_RE, (full, h1, rel, sym = "", meta, tail = "") => {
      if (!SprintEntropyBatchAdvisor.supportsHeadroomHeader(rel) || full.includes("[OO-HEADROOM:")) return full;
      const cleanLow = SprintManifestValidator.normalizeRelPath(rel).toLowerCase();
      const fileLines = linesByLow.get(cleanLow);
      if (!fileLines) return full;
      const tag = SprintEntropyBatchAdvisor.formatHeadroomTag(fileLines);
      return `${h1}${rel}${sym}${meta} ${tag}${tail}`;
    });
    return out;
  }

  /** Stamps [OO-HEADROOM] onto hydrated text pack fileSpecs in a non-mutating copy. */
  static stampHydratedSpecs(fileSpecs = [], linesByLow = null) {
    return (Array.isArray(fileSpecs) ? fileSpecs : []).map((sp) => {
      if (!sp || typeof sp.content !== "string") return sp;
      const stamped = SprintEntropyBatchAdvisor.stampHydratedTextHeaders(sp.content, linesByLow);
      if (stamped === sp.content) return sp;
      return { ...sp, content: stamped, bytes: new TextEncoder().encode(stamped).byteLength };
    });
  }
}
