/** Prunes Chat 2..N continuation packs, formats DONE tombstones, & guards >300 KB Turn-1 packs. */

import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const NON_DOC_PROJECTS = new Set(["config"]);
const SYNCED_COMMON_RE = /^([^/]+)\/lib\/javascript\/mxy\/core\//i;
const ROUTER_DOC_NAMES = new Set(["AGENTS.md", "INTERFACE.md", "INVENTORY.md", "DESIGN.md", "DECISIONS.md"]);

/** Prunes continuation handoff packs to <=240 KB, builds tombstones, and enforces >300 KB guards. */
export class SprintPackPruner {
  static CONTINUATION_PACK_CAP_BYTES = 245760;
  static INVENTORY_DROP_THRESHOLD_BYTES = 184320;
  static TURN1_ROLLBACK_GUARD_BYTES = 307200;

  /** Returns true when rawPath targets a downstream vendor-synced lib/javascript/mxy/core mirror. */
  static isSyncedCommonMirror(rawPath = "") {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm) return false;
    const match = norm.match(SYNCED_COMMON_RE);
    return Boolean(match && match[1].toLowerCase() !== "core");
  }

  /** Returns true when rawPath is a root or project governance/interface/inventory router doc. */
  static isGovernanceOrRouterPath(rawPath = "") {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm) return false;
    if (
      norm === "AGENTS.md" ||
      norm === "Makefile" ||
      norm === "WORKSPACE_INTERFACE.md" ||
      norm === "WORKSPACE_INVENTORY.md" ||
      norm.startsWith("config/prompts/profiles/")
    ) {
      return true;
    }
    const parts = norm.split("/");
    return parts.length === 3 && parts[1] === "docs" && ROUTER_DOC_NAMES.has(parts[2]);
  }

  /** Derives the 1:1 lib/ or Test* counterpart workspace path for rawPath, or null. */
  static deriveCounterpartPath(rawPath = "") {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm || SprintPackPruner.isSyncedCommonMirror(norm)) return null;
    const mirrorTest = SprintPlanReducer.deriveTestMirrorPath(norm);
    if (mirrorTest && !SprintPackPruner.isSyncedCommonMirror(mirrorTest)) return mirrorTest;
    const parts = norm.split("/");
    if (parts.length < 3 || parts[1] !== "tests") return null;
    const leaf = parts[parts.length - 1];
    const mTest = leaf.match(/^Test([A-Z][A-Za-z0-9_]*\.[A-Za-z0-9]+)$/);
    if (!mTest) return null;
    const candidate = [parts[0], "lib", ...parts.slice(2, -1), mTest[1]].join("/");
    return SprintPackPruner.isSyncedCommonMirror(candidate) ? null : candidate;
  }

  /** Formats a single DONE batch into a compact 1-line 'B{i} [DONE]: {title} ({N} files)' tombstone. */
  static formatBatchTombstone(batch = null, fallbackIndex = 1) {
    if (typeof batch === "string") {
      const cleanId = batch.trim() || "B" + fallbackIndex;
      const prefId = /^\d+$/.test(cleanId) ? "B" + cleanId : cleanId;
      return prefId + " [DONE]: Completed batch (0 files)";
    }
    const rawId = String(batch?.id || "B" + fallbackIndex).trim();
    const batchId = /^\d+$/.test(rawId) ? "B" + rawId : rawId;
    const title = String(batch?.title || batch?.name || "Completed batch").trim();
    const files = Array.isArray(batch?.expected_files) ? batch.expected_files : [];
    return batchId + " [DONE]: " + title + " (" + files.length + " files)";
  }

  /** Collects DONE batches 0..k-1 into ordered 1-line tombstone strings. */
  static buildDoneBatchTombstones(plan = null, completedBatchIds = []) {
    const allBatches = Array.isArray(plan?.batches) ? plan.batches : [];
    const curIdx = Math.max(0, Number(plan?.currentBatchIndex) || 0);
    const doneIdLowSet = new Set(
      (Array.isArray(completedBatchIds) ? completedBatchIds : [])
        .map((id) => String(id || "").trim().toLowerCase())
        .filter(Boolean)
    );
    const activeIdLow = String(allBatches[curIdx]?.id || "").trim().toLowerCase();
    const tombstones = [];
    const emittedLow = new Set();

    for (let i = 0; i < allBatches.length; i++) {
      const b = allBatches[i];
      if (!b || b.synthetic || String(b.id) === "0") continue;
      const low = String(b.id || "").trim().toLowerCase();
      if (!low || low === activeIdLow) continue;
      if (i < curIdx || doneIdLowSet.has(low)) {
        emittedLow.add(low);
        tombstones.push(SprintPackPruner.formatBatchTombstone(b, i + 1));
      }
    }
    for (const rawDoneId of Array.isArray(completedBatchIds) ? completedBatchIds : []) {
      const clean = String(rawDoneId || "").trim();
      const low = clean.toLowerCase();
      if (!clean || low === "0" || low === activeIdLow || emittedLow.has(low)) continue;
      emittedLow.add(low);
      tombstones.push(SprintPackPruner.formatBatchTombstone(clean, tombstones.length + 1));
    }
    return tombstones;
  }

  /** Formats DONE batch tombstones into the continuation prompt summary string. */
  static formatCompletedSummary(plan = null, completedBatchIds = []) {
    const tombstones = SprintPackPruner.buildDoneBatchTombstones(plan, completedBatchIds);
    return tombstones.length > 0 ? tombstones.join("\n") : "Turn-0 architecture plan";
  }

  /** Indexes disk paths, byte sizes, and measured paths from workspaceFiles. */
  static indexWorkspaceFileBytes(workspaceFiles = [], constituentBytes = null) {
    const existingRels = new Set();
    const bytesByRel = new Map();
    const measuredRels = new Set();
    for (const wf of workspaceFiles || []) {
      if (!wf || wf.external_only) continue;
      if (wf.rel_path) {
        const norm = SprintPlanReducer.normalizeRelPath(wf.rel_path);
        if (norm) {
          existingRels.add(norm);
          const sz = Number(wf.bytes ?? wf.size_bytes);
          if (Number.isFinite(sz) && sz >= 0) {
            bytesByRel.set(norm, sz);
            measuredRels.add(norm);
          }
        }
      }
      if (Array.isArray(wf.manifest_files)) {
        for (const mf of wf.manifest_files) {
          if (!mf?.rel_path || (mf.live_disk_sha12 !== undefined && !mf.live_disk_sha12)) continue;
          const mNorm = SprintPlanReducer.normalizeRelPath(mf.rel_path);
          if (!mNorm) continue;
          existingRels.add(mNorm);
          const mSz = Number(mf.bytes ?? mf.size_bytes);
          if (Number.isFinite(mSz) && mSz >= 0 && !bytesByRel.has(mNorm)) {
            bytesByRel.set(mNorm, mSz);
            measuredRels.add(mNorm);
          }
        }
      }
    }
    if (constituentBytes && typeof constituentBytes === "object") {
      for (const [rawK, rawV] of Object.entries(constituentBytes)) {
        const norm = SprintPlanReducer.normalizeRelPath(rawK);
        const sz = Number(rawV);
        if (norm && Number.isFinite(sz) && sz >= 0) {
          bytesByRel.set(norm, sz);
          measuredRels.add(norm);
        }
      }
    }
    return { existingRels, bytesByRel, measuredRels };
  }

  /** Returns conservative UTF-8 byte estimate for unmeasured workspace files. */
  static estimateFallbackBytes(rawPath = "") {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm) return 0;
    if (norm === "WORKSPACE_INTERFACE.md") return 150000;
    if (norm === "WORKSPACE_INVENTORY.md") return 95000;
    if (norm === "AGENTS.md") return 23000;
    if (norm.startsWith("config/prompts/profiles/")) return 4000;
    const parts = norm.split("/");
    if (parts.length === 3 && parts[1] === "docs") {
      if (parts[2] === "INTERFACE.md") return 85000;
      if (parts[2] === "INVENTORY.md") return 30000;
      if (parts[2] === "AGENTS.md") return 5000;
      return 12000;
    }
    return 8000;
  }

  static _hasPairedInterface(norm = "", admittedSet = null) {
    if (!admittedSet) return false;
    if (norm === "WORKSPACE_INVENTORY.md") return admittedSet.has("WORKSPACE_INTERFACE.md");
    const parts = norm.split("/");
    if (parts.length === 3 && parts[1] === "docs" && parts[2] === "INVENTORY.md") {
      return admittedSet.has(parts[0] + "/docs/INTERFACE.md");
    }
    return false;
  }

  static _isRouterInterfaceOrInventory(norm = "") {
    if (norm === "WORKSPACE_INTERFACE.md" || norm === "WORKSPACE_INVENTORY.md") return true;
    const parts = norm.split("/");
    return parts.length === 3 && parts[1] === "docs" && (parts[2] === "INTERFACE.md" || parts[2] === "INVENTORY.md");
  }

  static _isProjectRouterDoc(norm = "") {
    const parts = norm.split("/");
    return parts.length === 3 && parts[1] === "docs" && (parts[2] === "INTERFACE.md" || parts[2] === "INVENTORY.md");
  }

  static _admitAndOrderCandidates(
    candidates = [],
    maxBytes = 0,
    inventoryDropBytes = SprintPackPruner.INVENTORY_DROP_THRESHOLD_BYTES
  ) {
    const hasMeasured = candidates.some((c) => Boolean(c.measured) || Number(c.bytes) > 0);
    const useFallbackDefaults = hasMeasured || candidates.length > 9;
    const hydrated = candidates.map((item, idx) => {
      const rawSz = Number(item.bytes);
      const isMeasured = Boolean(item.measured) && Number.isFinite(rawSz) && rawSz >= 0;
      const effBytes = isMeasured
        ? rawSz
        : Number.isFinite(rawSz) && rawSz > 0
          ? rawSz
          : useFallbackDefaults
            ? SprintPackPruner.estimateFallbackBytes(item.norm)
            : 0;
      return { ...item, idx, effBytes };
    });
    const byPriority = hydrated
      .slice()
      .sort((a, b) => a.priority - b.priority || a.idx - b.idx);
    const admitted = new Set();
    let totalBytes = 0;
    for (const item of byPriority) {
      const forceRequired = item.priority === 0;
      if (!forceRequired && maxBytes > 0 && item.effBytes > 0 && totalBytes + item.effBytes > maxBytes) {
        continue;
      }
      if (
        !forceRequired &&
        inventoryDropBytes > 0 &&
        item.effBytes > 0 &&
        totalBytes + item.effBytes > inventoryDropBytes &&
        SprintPackPruner._hasPairedInterface(item.norm, admitted)
      ) {
        continue;
      }
      admitted.add(item.norm);
      totalBytes += item.effBytes;
    }
    if (inventoryDropBytes > 0 && totalBytes > inventoryDropBytes) {
      const pairedInvs = hydrated
        .filter((c) => c.priority !== 0 && admitted.has(c.norm) && SprintPackPruner._hasPairedInterface(c.norm, admitted))
        .sort((a, b) => b.effBytes - a.effBytes || b.idx - a.idx);
      for (const inv of pairedInvs) {
        if (totalBytes <= inventoryDropBytes) break;
        admitted.delete(inv.norm);
        totalBytes = Math.max(0, totalBytes - inv.effBytes);
      }
    }
    return hydrated.filter((c) => admitted.has(c.norm)).map((c) => c.norm);
  }

  static _buildLegacyBundleCatalogFallback({
    planTargets,
    activeExpected,
    activeCounterparts,
    excludedSet,
    directWsRels,
    existingRels,
    bytesByRel,
    maxBytes,
  }) {
    const candidateProjs = new Set(planTargets);
    for (const rel of activeExpected) {
      if (rel.includes("/")) candidateProjs.add(rel.split("/", 1)[0]);
    }
    const wantsConfigFiles = candidateProjs.has("config");
    const wantsRootIndexes =
      planTargets.length >= 3 || planTargets.includes("config") || candidateProjs.size >= 3 || wantsConfigFiles;
    const files = [];
    let totalBytes = 0;
    const tryAdd = (tok, sz = 0, force = false) => {
      if (!tok || files.includes(tok)) return false;
      if (!tok.startsWith("@") && (excludedSet.has(tok) || SprintPackPruner.isSyncedCommonMirror(tok))) return false;
      if (!force && maxBytes > 0 && sz > 0 && totalBytes + sz > maxBytes) return false;
      files.push(tok);
      totalBytes += sz;
      return true;
    };
    const addExisting = (rawRel, force = false) => {
      const norm = SprintPlanReducer.normalizeRelPath(rawRel);
      if (norm && existingRels.has(norm)) tryAdd(norm, bytesByRel.get(norm) || 0, force);
    };

    addExisting("AGENTS.md", true);
    addExisting("config/prompts/profiles/gemini_web.md", true);
    if (wantsRootIndexes) {
      addExisting("WORKSPACE_INTERFACE.md");
      addExisting("WORKSPACE_INVENTORY.md");
    }
    for (const proj of candidateProjs) {
      if (!proj || NON_DOC_PROJECTS.has(proj)) continue;
      addExisting(proj + "/docs/AGENTS.md", true);
      const bAll = proj + "/" + proj + "_bundle_all.txt";
      const bSlim = proj + "/" + proj + "_bundle.txt";
      if (directWsRels.has(bAll)) tryAdd("@bundle_all:" + proj, bytesByRel.get(bAll) || 0, false);
      else if (directWsRels.has(bSlim)) tryAdd("@bundle:" + proj, bytesByRel.get(bSlim) || 0, false);
    }
    for (const rel of [...activeExpected, ...activeCounterparts]) addExisting(rel, false);
    if (wantsConfigFiles) {
      const cfgRels = Array.from(directWsRels).filter((r) => r.startsWith("config/")).sort();
      for (const cfgRel of cfgRels) addExisting(cfgRel, false);
    }
    return files;
  }

  static _isPackableRel(rawPath, existingRels) {
    const norm = SprintPlanReducer.normalizeRelPath(rawPath);
    if (!norm || norm.startsWith("@") || SprintPackPruner.isSyncedCommonMirror(norm)) return false;
    if (!SprintPlanReducer.isSafeRelPath(norm) || SprintPlanReducer.isAlwaysGatedPath(norm)) return false;
    if (norm === "hcip/data/meta_operations_manual.md") return false;
    if (!existingRels || existingRels.size === 0 || existingRels.has(norm)) return true;
    if (norm.startsWith("config/")) return true;
    const parts = norm.split("/");
    return parts.length >= 3 && parts[1] === "data";
  }

  static _collectActiveAndExcludedSets(plan, remainingManifest, completedBatchIds, verifiedBatchFiles, contextFiles) {
    const allBatches = Array.isArray(plan?.batches) ? plan.batches : [];
    const remBatches = Array.isArray(remainingManifest?.batches) ? remainingManifest.batches : [];
    const curIdx = Math.max(0, Number(plan?.currentBatchIndex) || 0);
    const activeBatch = remBatches[0] || allBatches[curIdx] || null;
    const activeIdLow = String(activeBatch?.id || "").trim().toLowerCase();
    const origActive = allBatches.find((b) => String(b?.id || "").trim().toLowerCase() === activeIdLow) || activeBatch;

    const activeExpected = [];
    const activeCounterparts = [];
    const addActive = (rawRel) => {
      const norm = SprintPlanReducer.normalizeRelPath(rawRel);
      if (!norm || SprintPackPruner.isSyncedCommonMirror(norm)) return;
      if (!activeExpected.includes(norm)) activeExpected.push(norm);
      const cp = SprintPackPruner.deriveCounterpartPath(norm);
      if (cp && !activeExpected.includes(cp) && !activeCounterparts.includes(cp)) activeCounterparts.push(cp);
    };
    for (const rel of activeBatch?.expected_files || []) addActive(rel);
    for (const rel of origActive?.expected_files || []) addActive(rel);
    const origSet = new Set((origActive?.expected_files || []).map((r) => SprintPlanReducer.normalizeRelPath(r)));
    for (const vRel of verifiedBatchFiles || []) {
      const normV = SprintPlanReducer.normalizeRelPath(vRel);
      if (origSet.has(normV)) addActive(normV);
    }

    const keepSet = new Set([...activeExpected, ...activeCounterparts, ...contextFiles]);
    const doneIdLowSet = new Set((completedBatchIds || []).map((id) => String(id || "").trim().toLowerCase()));
    const excludedSet = new Set();
    for (let i = 0; i < allBatches.length; i++) {
      const b = allBatches[i];
      if (!b || b.synthetic) continue;
      const low = String(b.id || "").trim().toLowerCase();
      if (low === activeIdLow) continue;
      if (i < curIdx || doneIdLowSet.has(low)) {
        for (const rel of b.expected_files || []) {
          const norm = SprintPlanReducer.normalizeRelPath(rel);
          if (norm && !keepSet.has(norm)) excludedSet.add(norm);
        }
      }
    }
    for (const downBatch of remBatches.slice(1)) {
      for (const rel of downBatch?.expected_files || []) {
        const norm = SprintPlanReducer.normalizeRelPath(rel);
        if (norm && !keepSet.has(norm)) excludedSet.add(norm);
      }
    }
    return { activeBatch, activeExpected, activeCounterparts, excludedSet };
  }

  /** Builds <=240 KB continuation handoff files with routers + active batch k only. */
  static buildContinuationPackFiles({
    plan = null,
    remainingManifest = null,
    workspaceFiles = [],
    completedBatchIds = [],
    verifiedBatchFiles = [],
    isDataOnly = false,
    explicitContextOnly = false,
    maxBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES,
  } = {}) {
    const { existingRels, bytesByRel, measuredRels } = SprintPackPruner.indexWorkspaceFileBytes(workspaceFiles);
    const hasWs = existingRels.size > 0;
    const rawCtx = [
      ...(Array.isArray(remainingManifest?.context_files) ? remainingManifest.context_files : []),
      ...(Array.isArray(plan?.context_files) ? plan.context_files : []),
    ];
    const contextFiles = [];
    for (const rawPath of rawCtx) {
      const norm = SprintPlanReducer.normalizeRelPath(rawPath);
      if (norm && !SprintPackPruner.isSyncedCommonMirror(norm) && !contextFiles.includes(norm)) {
        contextFiles.push(norm);
      }
    }

    if (explicitContextOnly) {
      return contextFiles.filter(
        (rel) => !SprintPackPruner._isRouterInterfaceOrInventory(rel) && SprintPackPruner._isPackableRel(rel, existingRels)
      );
    }

    const { activeExpected, activeCounterparts, excludedSet } = SprintPackPruner._collectActiveAndExcludedSets(
      plan, remainingManifest, completedBatchIds, verifiedBatchFiles, contextFiles
    );
    const planTargets = Array.isArray(plan?.target_projects)
      ? plan.target_projects.map((p) => String(p || "").trim()).filter(Boolean)
      : [];
    const directWsRels = new Set();
    for (const wf of workspaceFiles || []) {
      if (wf && !wf.external_only && wf.rel_path) directWsRels.add(SprintPlanReducer.normalizeRelPath(wf.rel_path));
    }
    const hasProjectRouters = !hasWs || Array.from(existingRels).some((r) => SprintPackPruner._isProjectRouterDoc(r));
    const hasBundleEntries = Array.from(directWsRels).some((r) => r.endsWith("_bundle_all.txt") || r.endsWith("_bundle.txt"));
    if (contextFiles.length === 0 && !isDataOnly && hasWs && hasBundleEntries && !hasProjectRouters) {
      return SprintPackPruner._buildLegacyBundleCatalogFallback({
        planTargets, activeExpected, activeCounterparts, excludedSet, directWsRels, existingRels, bytesByRel, maxBytes,
      });
    }

    const activeProjects = [];
    for (const rel of activeExpected) {
      const proj = rel.includes("/") ? rel.split("/", 1)[0] : "";
      if (proj && !NON_DOC_PROJECTS.has(proj) && !activeProjects.includes(proj)) activeProjects.push(proj);
    }
    if (activeProjects.length === 0) {
      for (const proj of planTargets) {
        if (proj && !NON_DOC_PROJECTS.has(proj) && !activeProjects.includes(proj)) activeProjects.push(proj);
      }
    }

    const onDisk = (norm) => !hasWs || existingRels.has(norm);
    const hasAnyProjInterface =
      !isDataOnly &&
      (activeProjects.some((p) => onDisk(p + "/docs/INTERFACE.md")) ||
        contextFiles.some((r) => r.endsWith("/docs/INTERFACE.md") && SprintPackPruner._isProjectRouterDoc(r) && onDisk(r)));
    const allTargetsCovered =
      !planTargets.includes("config") &&
      planTargets.length > 0 &&
      planTargets.every((p) => activeProjects.includes(p) && onDisk(p + "/docs/INTERFACE.md"));
    const wantsRootIndexes =
      !isDataOnly &&
      !allTargetsCovered &&
      (!hasAnyProjInterface || planTargets.length >= 3 || planTargets.includes("config"));
    const candidates = [];
    const pushCand = (rawRel, priority, allowPackableFallback = false) => {
      const norm = SprintPlanReducer.normalizeRelPath(rawRel);
      if (!norm || norm.startsWith("@") || excludedSet.has(norm) || SprintPackPruner.isSyncedCommonMirror(norm)) return;
      if (candidates.some((c) => c.norm === norm)) return;
      const okDisk = allowPackableFallback ? SprintPackPruner._isPackableRel(norm, existingRels) : onDisk(norm);
      if (!okDisk) return;
      candidates.push({ norm, priority, bytes: bytesByRel.get(norm) || 0, measured: measuredRels.has(norm) });
    };

    pushCand("AGENTS.md", 0);
    pushCand("config/prompts/profiles/gemini_web.md", 0);
    if (wantsRootIndexes) {
      pushCand("WORKSPACE_INTERFACE.md", 4);
      pushCand("WORKSPACE_INVENTORY.md", 5);
    }
    for (const proj of activeProjects) {
      pushCand(proj + "/docs/AGENTS.md", 0);
      if (!isDataOnly) {
        pushCand(proj + "/docs/INTERFACE.md", 3);
        pushCand(proj + "/docs/INVENTORY.md", 4);
      }
    }
    for (const ctxRel of contextFiles) {
      if (isDataOnly && SprintPackPruner._isRouterInterfaceOrInventory(ctxRel)) continue;
      if (!isDataOnly && hasAnyProjInterface && (ctxRel === "WORKSPACE_INTERFACE.md" || ctxRel === "WORKSPACE_INVENTORY.md")) {
        continue;
      }
      const prio = ctxRel.endsWith("INVENTORY.md") ? 4 : SprintPackPruner._isRouterInterfaceOrInventory(ctxRel) ? 3 : 1;
      pushCand(ctxRel, prio, true);
    }
    for (let i = 0; i < activeExpected.length; i++) pushCand(activeExpected[i], i === 0 ? 0 : 1);
    for (const cpRel of activeCounterparts) pushCand(cpRel, 2);

    return SprintPackPruner._admitAndOrderCandidates(candidates, maxBytes);
  }

  /** Evaluates POST /pack response against 240 KB continuation and 300 KB caps. */
  static evaluateTurn1PackGuard(packData = null, fileSpecs = []) {
    let specBytes = 0;
    for (const sp of Array.isArray(fileSpecs) ? fileSpecs : []) {
      if (!sp || typeof sp !== "object") continue;
      const explicit = Number(sp.bytes ?? sp.size_bytes ?? sp.file?.size ?? sp.blob?.size);
      if (Number.isFinite(explicit) && explicit > 0) {
        specBytes += explicit;
      } else if (typeof sp.content === "string") {
        specBytes += new TextEncoder().encode(sp.content).byteLength;
      }
    }
    const metaBytes = Number(packData?.total_pack_bytes);
    const totalBytes = Number.isFinite(metaBytes) && metaBytes > specBytes ? metaBytes : specBytes;
    const continuationCapBytes = SprintPackPruner.CONTINUATION_PACK_CAP_BYTES;
    const rollbackGuardBytes = SprintPackPruner.TURN1_ROLLBACK_GUARD_BYTES;
    const overContinuationCap =
      Boolean(packData?.over_continuation_cap) || totalBytes > continuationCapBytes;
    const overRollbackGuard =
      Boolean(packData?.over_turn1_rollback_guard) || totalBytes > rollbackGuardBytes;
    let warningMessage = null;
    if (overRollbackGuard) {
      const serverWarn = typeof packData?.rollback_warning === "string" ? packData.rollback_warning.trim() : "";
      const kbLbl = Math.round(totalBytes / 1024);
      warningMessage =
        serverWarn ||
        "Pre-mount rollback risk: Turn-1 pack (" +
          kbLbl +
          " KB / " +
          totalBytes +
          " B) exceeds 300 KB (307,200 B) guard; trim optional bulk files below 240 KB.";
    }
    return {
      totalBytes,
      continuationCapBytes,
      rollbackGuardBytes,
      overContinuationCap,
      overRollbackGuard,
      warningMessage,
    };
  }

  static _computeTrimDropRank(
    norm = "",
    isMirror = false,
    isBundleShorthand = false,
    isRouter = false,
    isDeclaredContext = false
  ) {
    if (isMirror) return 0;
    if (isBundleShorthand) return 1;
    if (!isRouter && !isDeclaredContext) return 2;
    if (norm === "WORKSPACE_INVENTORY.md") return 3;
    if (norm === "WORKSPACE_INTERFACE.md") return 4;
    if (
      !isDeclaredContext &&
      (norm.endsWith("/docs/INVENTORY.md") ||
        norm.endsWith("/docs/DESIGN.md") ||
        norm.endsWith("/docs/DECISIONS.md"))
    ) {
      return 5;
    }
    if (!isDeclaredContext && norm.endsWith("/docs/INTERFACE.md")) return 6;
    return isDeclaredContext ? 7 : 8;
  }

  /** Trims mirrors, duplicate root/inventory routers, and bulk files <=targetBytes. */
  static trimPackFilesForGuard(files = [], packData = null, opts = {}) {
    const targetBytes = Number(opts.targetBytes) || SprintPackPruner.CONTINUATION_PACK_CAP_BYTES;
    const activeSet = new Set(
      (Array.isArray(opts.activeBatchFiles) ? opts.activeBatchFiles : []).map((f) => SprintPlanReducer.normalizeRelPath(f))
    );
    const contextSet = new Set(
      (Array.isArray(opts.contextFiles) ? opts.contextFiles : [])
        .map((f) => SprintPlanReducer.normalizeRelPath(f))
        .filter((f) => Boolean(f && !SprintPackPruner.isSyncedCommonMirror(f)))
    );
    const { bytesByRel } = SprintPackPruner.indexWorkspaceFileBytes(
      opts.workspaceFiles || [],
      packData?.constituent_bytes || null
    );
    for (const sp of packData?.file_specs || []) {
      if (sp?.rel_path && Number(sp.bytes ?? sp.size_bytes) > 0 && !bytesByRel.has(sp.rel_path)) {
        bytesByRel.set(SprintPlanReducer.normalizeRelPath(sp.rel_path), Number(sp.bytes ?? sp.size_bytes));
      }
      for (const mf of sp?.manifest_files || []) {
        const mNorm = SprintPlanReducer.normalizeRelPath(mf?.rel_path);
        if (mNorm && Number(mf?.bytes) > 0 && !bytesByRel.has(mNorm)) bytesByRel.set(mNorm, Number(mf.bytes));
      }
    }

    const entries = [];
    for (const rawTok of Array.isArray(files) ? files : []) {
      const tok = String(rawTok || "").trim();
      if (!tok) continue;
      const norm = tok.startsWith("@") ? tok : SprintPlanReducer.normalizeRelPath(tok);
      if (!norm) continue;
      const isMirror = !norm.startsWith("@") && SprintPackPruner.isSyncedCommonMirror(norm);
      const isProtected =
        !isMirror &&
        (norm === "AGENTS.md" ||
          norm.startsWith("config/prompts/profiles/") ||
          norm.endsWith("/docs/AGENTS.md") ||
          activeSet.has(norm));
      const isBundleShorthand = norm.startsWith("@bundle") || norm.startsWith("@data:");
      const isRouter = !norm.startsWith("@") && SprintPackPruner.isGovernanceOrRouterPath(norm);
      const isDeclaredContext = !isMirror && !norm.startsWith("@") && contextSet.has(norm);
      const sz = bytesByRel.get(norm) || (isBundleShorthand ? 180000 : 0);
      const dropRank = SprintPackPruner._computeTrimDropRank(
        norm, isMirror, isBundleShorthand, isRouter, isDeclaredContext
      );
      entries.push({ rawTok: tok, norm, isMirror, isProtected, isDeclaredContext, dropRank, bytes: sz, dropped: false });
    }

    let estTotal = entries.reduce((acc, e) => acc + e.bytes, 0);
    const guardTotal = Number(packData?.total_pack_bytes) || estTotal;
    if (estTotal < guardTotal && entries.some((e) => !e.isProtected && e.bytes === 0)) {
      const unmeasured = entries.filter((e) => !e.isProtected && e.bytes === 0);
      const share = Math.ceil((guardTotal - estTotal) / unmeasured.length);
      for (const u of unmeasured) u.bytes = share;
      estTotal = entries.reduce((acc, e) => acc + e.bytes, 0);
    }

    const hasProjInterface = entries.some((e) => !e.isMirror && e.norm.endsWith("/docs/INTERFACE.md"));
    for (const e of entries) {
      const dupRoot = hasProjInterface && !e.isProtected && (e.norm === "WORKSPACE_INTERFACE.md" || e.norm === "WORKSPACE_INVENTORY.md");
      if (e.isMirror || dupRoot) {
        e.dropped = true;
        estTotal = Math.max(0, estTotal - e.bytes);
      }
    }
    const droppable = entries
      .filter((e) => !e.dropped && !e.isProtected)
      .sort((a, b) => a.dropRank - b.dropRank || b.bytes - a.bytes);

    for (const cand of droppable) {
      if (estTotal <= targetBytes || entries.filter((e) => !e.dropped).length <= 1) break;
      cand.dropped = true;
      estTotal = Math.max(0, estTotal - cand.bytes);
    }

    const invCap = Math.min(targetBytes, SprintPackPruner.INVENTORY_DROP_THRESHOLD_BYTES);
    if (estTotal > invCap) {
      const keptNorms = new Set(entries.filter((e) => !e.dropped).map((e) => e.norm));
      const pairedInvs = entries
        .filter((e) => !e.dropped && !e.isProtected && SprintPackPruner._hasPairedInterface(e.norm, keptNorms))
        .sort((a, b) => b.bytes - a.bytes);
      for (const inv of pairedInvs) {
        if (estTotal <= invCap || entries.filter((e) => !e.dropped).length <= 1) break;
        inv.dropped = true;
        keptNorms.delete(inv.norm);
        estTotal = Math.max(0, estTotal - inv.bytes);
      }
    }

    return {
      trimmed: entries.some((e) => e.dropped),
      files: entries.filter((e) => !e.dropped).map((e) => e.rawTok),
      droppedFiles: entries.filter((e) => e.dropped).map((e) => e.rawTok),
      estimatedBytes: estTotal,
    };
  }
}
