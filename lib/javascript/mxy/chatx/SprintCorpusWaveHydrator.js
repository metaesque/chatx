/**
 * Pre-seeded [SPRINT] corpus wave normalizer and per-batch /raw-file hydrator.
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const LEADING_GEAR_RE = /^\[\s*(?:XHIGH|HIGH|MED|LOW|NONE)\s*\][ \t]*(?:\n+)?/i;
const OUTER_FENCE_RE = /^(`{3,})[A-Za-z0-9_.-]*[ \t]*\n([\s\S]*?)\n\1\s*$/;
const STANDALONE_SPRINT_RE = /^\[SPRINT\]\s*([\s\S]*?)\s*\[\/SPRINT\]$/i;

function _attachNonEnumerableHandles(target, blob, file) {
  if (blob) {
    Object.defineProperty(target, "blob", {
      value: blob,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  if (file) {
    Object.defineProperty(target, "file", {
      value: file,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return target;
}

function _buildSlimRecordSpec(spec) {
  if (spec && (spec.is_binary || spec.isBinary || spec.raw_url || spec.rawUrl)) {
    return BinaryMediaSpecHydrator.toLightweightDescriptor(spec);
  }
  return {
    name: spec.name || spec.uploadName || "attachment.txt",
    uploadName: spec.uploadName || spec.upload_name || spec.name || "attachment.txt",
    safeName: spec.safeName || spec.uploadName || spec.name || "attachment.txt",
    rel_path: spec.rel_path || spec.path || null,
    bytes: Number(spec.size_bytes ?? spec.bytes) || 0,
    sha256_12: spec.sha256_12 || null,
    is_binary: false,
    ...(Array.isArray(spec.manifest_files) ? { manifest_files: spec.manifest_files } : {}),
  };
}

/** Hydrates pre-seeded corpus [SPRINT] waves and per-batch media inputs. */
export class SprintCorpusWaveHydrator {
  /** Extracts standalone [SPRINT] JSON text from prompt, or null. */
  static extractStandaloneSprintJson(rawPrompt = "") {
    let text = String(rawPrompt || "").replace(/\r\n?/g, "\n").trim();
    if (!text || !/\[SPRINT\]/i.test(text)) return null;
    text = text.replace(LEADING_GEAR_RE, "").trim();
    const fenceMatch = text.match(OUTER_FENCE_RE);
    if (fenceMatch) text = fenceMatch[2].trim();
    const sprintMatch = text.match(STANDALONE_SPRINT_RE);
    return sprintMatch ? sprintMatch[1].trim() : null;
  }

  /** Detects a pre-seeded max_discovery_turns=0 [SPRINT] manifest. */
  static detectPreSeededManifest(itemOrPrompt = null) {
    const isObj = Boolean(itemOrPrompt && typeof itemOrPrompt === "object");
    const preState = isObj ? itemOrPrompt.seed_sprint_state || itemOrPrompt.seedSprintState || null : null;
    const rawObj = isObj
      ? itemOrPrompt.sprint_manifest || itemOrPrompt.sprintManifest || preState?.manifest || preState?.plan || null
      : null;
    if (rawObj && typeof rawObj === "object") {
      const vRes = SprintPlanReducer.validateManifest(rawObj);
      if (!vRes.ok) return { isPreSeeded: false, invalidManifest: true, manifest: null, error: vRes.error };
      const isPre = vRes.manifest.max_discovery_turns === 0 && vRes.manifest.batches.length > 0;
      return {
        isPreSeeded: isPre,
        preNormalized: Boolean(isPre && (preState || itemOrPrompt.is_preseeded_sprint || itemOrPrompt.isPreSeededSprint)),
        manifest: isPre ? vRes.manifest : null,
        error: null,
      };
    }
    const rawPrompt = isObj ? String(itemOrPrompt.prompt || "") : String(itemOrPrompt || "");
    const innerJson = SprintCorpusWaveHydrator.extractStandaloneSprintJson(rawPrompt);
    if (!innerJson) return { isPreSeeded: false, preNormalized: false, manifest: null, error: null };
    const seedRes = SprintPlanReducer.validateSeedManifest(innerJson);
    if (seedRes.ok) return { isPreSeeded: false, isSeed: true, preNormalized: false, manifest: null, error: null };
    const mRes = SprintPlanReducer.validateManifest(innerJson);
    if (!mRes.ok) return { isPreSeeded: false, invalidManifest: true, manifest: null, error: mRes.error };
    const isPre = mRes.manifest.max_discovery_turns === 0 && mRes.manifest.batches.length > 0;
    return { isPreSeeded: isPre, preNormalized: false, manifest: isPre ? mRes.manifest : null, error: null };
  }

  /** Normalizes a binary path or /raw-file object into a lightweight binary descriptor. */
  static toBinaryFileSpec(rawEntry) {
    if (typeof rawEntry === "string") {
      const rel = SprintPlanReducer.normalizeRelPath(rawEntry);
      return rel ? BinaryMediaSpecHydrator.toLightweightDescriptor(rel) : null;
    }
    if (!rawEntry || typeof rawEntry !== "object") return null;
    const rel = SprintPlanReducer.normalizeRelPath(rawEntry.rel_path || rawEntry.path || "");
    const rawRoute =
      rawEntry.raw_url ||
      rawEntry.rawUrl ||
      rawEntry.raw_file_path ||
      rawEntry.raw_file_url ||
      rawEntry.url ||
      rawEntry.endpoint ||
      rel;
    return BinaryMediaSpecHydrator.toLightweightDescriptor({
      ...rawEntry,
      ...(rel ? { rel_path: rel } : {}),
      raw_url: BinaryMediaSpecHydrator.normalizeRawFileRoute(rawRoute),
      is_binary: true,
    });
  }

  /** Partitions batch input_files into text paths and binary specs. */
  static partitionBatchInputEntries(inputEntries = []) {
    const textFiles = [], binarySpecs = [], seenText = new Set(), seenBin = new Set();
    for (const item of Array.isArray(inputEntries) ? inputEntries : []) {
      if (typeof item === "string") {
        const clean = SprintPlanReducer.normalizeRelPath(item);
        if (!clean || !SprintPlanReducer.isSafeRelPath(clean)) continue;
        const low = clean.toLowerCase();
        if (BinaryMediaSpecHydrator.isBinaryMediaPath(clean)) {
          if (!seenBin.has(low)) {
            seenBin.add(low);
            binarySpecs.push(SprintCorpusWaveHydrator.toBinaryFileSpec(clean));
          }
        } else if (!seenText.has(low)) {
          seenText.add(low);
          textFiles.push(clean);
        }
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const spec = SprintCorpusWaveHydrator.toBinaryFileSpec(item);
        const key = String(spec?.rel_path || spec?.raw_url || spec?.name || "").toLowerCase();
        if (spec && key && !seenBin.has(key)) {
          seenBin.add(key);
          binarySpecs.push(spec);
        }
      }
    }
    return { textFiles, binarySpecs };
  }

  /** Prunes prior-batch binary input specs not used by the active batch. */
  static prunePriorBatchInputSpecs(plan, batch, fileSpecs = []) {
    const list = Array.isArray(fileSpecs) ? fileSpecs : [];
    if (list.length === 0 || !Array.isArray(plan?.batches) || plan.batches.length <= 1) return list;
    const addKeys = (entries, relSet, nameSet) => {
      for (const it of Array.isArray(entries) ? entries : []) {
        const rel = SprintPlanReducer.normalizeRelPath(typeof it === "string" ? it : it?.rel_path || it?.path || "");
        const nm = String(
          typeof it === "string"
            ? rel.split("/").pop()
            : it?.safeName || it?.uploadName || it?.upload_name || it?.name || rel.split("/").pop() || ""
        ).trim().toLowerCase();
        if (rel) relSet.add(rel.toLowerCase());
        if (nm) nameSet.add(nm);
      }
    };
    const curRels = new Set(), curNames = new Set(), otherRels = new Set(), otherNames = new Set();
    addKeys([...(batch?.input_files || []), ...(batch?.context_files || []), ...(batch?.expected_files || [])], curRels, curNames);
    for (const b of plan.batches) {
      if (b && b.id !== batch?.id) addKeys([...(b.input_files || []), ...(b.context_files || [])], otherRels, otherNames);
    }
    if (otherRels.size === 0 && otherNames.size === 0) return list;
    return list.filter((sp) => {
      if (!sp || typeof sp !== "object") return false;
      const rLow = SprintPlanReducer.normalizeRelPath(sp.rel_path || sp.path || "").toLowerCase();
      const nLow = String(sp.safeName || sp.uploadName || sp.upload_name || sp.name || "").trim().toLowerCase();
      const isBin = Boolean(sp.is_binary || sp.isBinary || BinaryMediaSpecHydrator.isBinaryMediaPath(rLow || nLow));
      if (!isBin) return true;
      if (rLow) return !(otherRels.has(rLow) && !curRels.has(rLow));
      return !(nLow && otherNames.has(nLow) && !curNames.has(nLow));
    });
  }

  /** Filters batch input entries down to unattached paths and media specs. */
  static filterPendingBatchInputs(batch = null, { attachedLow = null, mergedSpecs = [], rawLedger = null } = {}) {
    const rawInputs = [
      ...(Array.isArray(batch?.input_files) ? batch.input_files : []),
      ...(Array.isArray(batch?.context_files) ? batch.context_files : []),
    ];
    if (rawInputs.length === 0) return [];
    const seenLow = attachedLow instanceof Set ? attachedLow : new Set();
    const attachedUnscopedNames = new Set();
    for (const sp of Array.isArray(mergedSpecs) ? mergedSpecs : []) {
      const nm = String(sp?.safeName || sp?.uploadName || sp?.upload_name || sp?.name || "").trim().toLowerCase();
      if (nm && !sp?.rel_path && !sp?.packed) attachedUnscopedNames.add(nm);
    }
    for (const kf of Array.isArray(rawLedger?.kvFiles) ? rawLedger.kvFiles : []) {
      if (!kf || kf.compacted || kf.status === "EVICTED" || kf.rel_path || kf.relPath) continue;
      const nm = String(kf.uploadName || kf.upload_name || kf.name || "").trim().toLowerCase();
      if (nm) attachedUnscopedNames.add(nm);
    }
    return rawInputs.filter((it) => {
      const rel = SprintPlanReducer.normalizeRelPath(typeof it === "string" ? it : it?.rel_path || it?.path || "");
      const rLow = rel.toLowerCase();
      const leaf = String(
        typeof it === "string"
          ? rel.split("/").pop()
          : it?.safeName || it?.uploadName || it?.upload_name || it?.name || rel.split("/").pop() || ""
      ).trim().toLowerCase();
      if (rLow && seenLow.has(rLow)) return false;
      if (leaf && (attachedUnscopedNames.has(leaf) || (!rLow && seenLow.has(leaf)))) return false;
      return Boolean(rLow || leaf);
    });
  }

  /** Keeps binary specs as slim IPC-safe descriptors unless eagerFetch is set. */
  static async hydrateSpecsForTransport(fileSpecs = [], bridge = null, opts = {}) {
    if (!Array.isArray(fileSpecs) || fileSpecs.length === 0) return [];
    if (opts?.eagerFetch !== true) {
      return BinaryMediaSpecHydrator.sanitizeSpecsForIpc(fileSpecs);
    }
    const BlobCls = opts?.env?.Blob || globalThis.Blob;
    const FileCls = opts?.env?.File || globalThis.File;
    const cleaned = fileSpecs.map((sp) => {
      if (!sp || typeof sp !== "object") return sp;
      const hasValidBlob = typeof BlobCls === "function" && sp.blob instanceof BlobCls;
      const hasValidFile = typeof FileCls === "function" && sp.file instanceof FileCls;
      if ((sp.blob && !hasValidBlob) || (sp.file && !hasValidFile)) {
        const copy = { ...sp };
        if (!hasValidBlob) delete copy.blob;
        if (!hasValidFile) delete copy.file;
        return copy;
      }
      return sp;
    });
    const hydrated = await BinaryMediaSpecHydrator.hydrateFileSpecs(cleaned, bridge, {
      ...opts,
      includeBase64: true,
    });
    return hydrated.map((sp) => {
      if (!sp || typeof sp !== "object" || !(sp.is_binary || sp.isBinary || sp.encoding === "base64")) {
        return sp;
      }
      const { blob, file, ...serializable } = sp;
      const b64 = String(serializable.content || serializable.base64 || "");
      const out = {
        ...serializable,
        is_binary: true,
        ...(b64 ? { encoding: "base64", content: b64 } : {}),
      };
      return _attachNonEnumerableHandles(
        out,
        typeof BlobCls === "function" && blob instanceof BlobCls ? blob : null,
        typeof FileCls === "function" && file instanceof FileCls ? file : null
      );
    });
  }

  /** Packs text inputs and hydrates per-batch /raw-file media specs. */
  static async hydrateBatchInputSpecs(
    batch = null,
    { sprintId = "", bridge = null, packSharedFiles = [], existingFileSpecs = [], provenance = {}, opts = {} } = {}
  ) {
    const rawInputs = [
      ...(Array.isArray(batch?.input_files) ? batch.input_files : []),
      ...(Array.isArray(batch?.context_files) ? batch.context_files : []),
    ];
    const sharedPart = SprintCorpusWaveHydrator.partitionBatchInputEntries(packSharedFiles);
    const batchPart = SprintCorpusWaveHydrator.partitionBatchInputEntries(rawInputs);
    const existingRelsLow = new Set();
    const existingNamesLow = new Set();
    for (const sp of Array.isArray(existingFileSpecs) ? existingFileSpecs : []) {
      if (!sp || typeof sp !== "object") continue;
      if (sp.rel_path) existingRelsLow.add(SprintPlanReducer.normalizeRelPath(sp.rel_path).toLowerCase());
      for (const mf of Array.isArray(sp.manifest_files) ? sp.manifest_files : []) {
        if (mf?.rel_path) existingRelsLow.add(SprintPlanReducer.normalizeRelPath(mf.rel_path).toLowerCase());
      }
      const nm = String(sp.safeName || sp.uploadName || sp.upload_name || sp.name || "").trim().toLowerCase();
      if (nm) existingNamesLow.add(nm);
    }

    const textFiles = [];
    for (const rel of [...sharedPart.textFiles, ...batchPart.textFiles]) {
      const low = rel.toLowerCase();
      if (!existingRelsLow.has(low) && !textFiles.some((p) => p.toLowerCase() === low)) textFiles.push(rel);
    }
    const pendingBinSpecs = [...sharedPart.binarySpecs, ...batchPart.binarySpecs].filter((sp) => {
      const rLow = sp.rel_path ? sp.rel_path.toLowerCase() : "";
      const nLow = String(sp.safeName || sp.uploadName || sp.name || "").toLowerCase();
      return !(rLow && existingRelsLow.has(rLow)) && !(nLow && !rLow && existingNamesLow.has(nLow));
    });

    const packName =
      String(opts?.packName || "").trim() ||
      SprintPlanReducer.formatSprintPackName(sprintId || "wave", batch?.id || "b1", opts?.packNameOpts || {});
    const outSpecs = [];
    if (textFiles.length > 0) {
      if (!bridge || typeof bridge.packFiles !== "function") {
        throw new Error("Bridge packFiles unavailable for corpus wave text context packing.");
      }
      const packRes = await bridge.packFiles({ files: textFiles, mode: "pack", packName, ...provenance });
      if (!packRes?.ok || !Array.isArray(packRes.data?.file_specs)) {
        throw new Error(packRes?.error || packRes?.data?.error || "Failed to pack corpus wave context_files.");
      }
      outSpecs.push(...(await SprintCorpusWaveHydrator.hydrateSpecsForTransport(packRes.data.file_specs, bridge, opts)));
    }
    if (pendingBinSpecs.length > 0) {
      outSpecs.push(...(await SprintCorpusWaveHydrator.hydrateSpecsForTransport(pendingBinSpecs, bridge, opts)));
    }
    return {
      ok: true,
      changed: outSpecs.length > 0,
      packName,
      textFiles,
      binarySpecs: pendingBinSpecs,
      fileSpecs: outSpecs,
    };
  }

  /** Builds seedSprintState for direct EXECUTE_SPRINT_HANDOFF launch. */
  static buildSeedSprintState(
    manifest,
    { plan = null, prompt = "", gear = "", packName = "", fileSpecs = [], shouldSend = true } = {}
  ) {
    const runtimePlan = plan || SprintPlanReducer.createRuntimePlan(manifest);
    const batch1 = runtimePlan.batches[0] || {};
    const isDesign = runtimePlan.kind === "design";
    const effGear = SprintPlanReducer.normalizeGear(gear || batch1.gear, "MED") || "MED";
    const effSend = isDesign ? false : Boolean(shouldSend);
    const rawBody = String(prompt || batch1.prompt || "").replace(/\r\n?/g, "\n").trim();
    const effPrompt =
      rawBody && effGear !== "NONE" && !LEADING_GEAR_RE.test(rawBody)
        ? `[${effGear}]\n${rawBody}`
        : rawBody;
    const effPackName =
      String(packName || "").trim() ||
      SprintPlanReducer.formatSprintPackName(runtimePlan.sprint_id, batch1.id || "b1");
    const remainingManifest = SprintPlanReducer.buildRemainingManifest(runtimePlan, { startIndex: 0 });
    const slimSpecs = (Array.isArray(fileSpecs) ? fileSpecs : []).filter(Boolean).map(_buildSlimRecordSpec);
    const autonomy = isDesign ? "manual" : runtimePlan.autonomy_mode || "yolo";
    return {
      kind: "manifest",
      sprint_id: runtimePlan.sprint_id,
      plan: runtimePlan,
      manifest: remainingManifest,
      remainingManifest,
      autonomyMode: autonomy,
      yoloAutoStart: isDesign ? false : autonomy === "yolo",
      maxDiscoveryTurns: 0,
      dataOnly: Boolean(runtimePlan.data_only),
      manualActions: Array.isArray(runtimePlan.manual_actions) ? runtimePlan.manual_actions.slice() : [],
      currentBatchIndex: 0,
      batchId: String(batch1.id || "1"),
      gear: effGear,
      nextGear: effGear,
      shouldSend: effSend,
      sent: effSend,
      handoffPrompt: effPrompt,
      seedPrompt: effPrompt,
      handoffFileSpecs: slimSpecs,
      seedFileSpecs: slimSpecs,
      packName: effPackName,
    };
  }

  /** Normalizes and hydrates a claimed /composer-queue sprint item. */
  static async prepareRelayQueueItem(item = {}, bridge = null, opts = {}) {
    const src = item && typeof item === "object" ? item : {};
    const reqSend = Boolean(src.should_send ?? src.shouldSend ?? src.mode === "send");
    const rawSpecs = Array.isArray(src.file_specs)
      ? src.file_specs
      : Array.isArray(src.fileSpecs)
      ? src.fileSpecs
      : [];
    const detected = SprintCorpusWaveHydrator.detectPreSeededManifest(src);
    if (detected.invalidManifest) {
      throw new Error(detected.error || "Invalid [SPRINT] manifest on composer queue.");
    }
    if (!detected.isPreSeeded || !detected.manifest) {
      const hydratedPlain = await SprintCorpusWaveHydrator.hydrateSpecsForTransport(rawSpecs, bridge, opts);
      return {
        isPreSeededSprint: false,
        fileSpecs: hydratedPlain,
        prompt: String(src.prompt || ""),
        gear: String(src.gear || "NONE"),
        shouldSend: reqSend,
        packName: String(src.pack_name || src.packName || "composer_pack.txt"),
        seedSprintState: null,
        sprintId: String(src.sprint_id || src.sprintId || ""),
      };
    }

    const sharedCtx = (detected.manifest.context_files || []).filter(
      (p) => !BinaryMediaSpecHydrator.isBinaryMediaPath(p)
    );
    const cleanManifest = { ...detected.manifest, context_files: sharedCtx };
    const runtimePlan = SprintPlanReducer.createRuntimePlan(cleanManifest);
    const batch1 = runtimePlan.batches[0] || {};
    const packName =
      String(src.pack_name || src.packName || "").trim() ||
      SprintPlanReducer.formatSprintPackName(runtimePlan.sprint_id, batch1.id || "b1");

    let fileSpecs = [];
    if (detected.preNormalized && (rawSpecs.length > 0 || (sharedCtx.length === 0 && !(batch1.input_files || []).length))) {
      fileSpecs = await SprintCorpusWaveHydrator.hydrateSpecsForTransport(rawSpecs, bridge, opts);
    } else {
      const preExisting = await SprintCorpusWaveHydrator.hydrateSpecsForTransport(rawSpecs, bridge, opts);
      const extraShared = [...sharedCtx];
      if (src.wave_pack_rel && SprintPlanReducer.isSafeRelPath(src.wave_pack_rel)) {
        const normWave = SprintPlanReducer.normalizeRelPath(src.wave_pack_rel);
        if (!extraShared.includes(normWave)) extraShared.push(normWave);
      }
      const hyd = await SprintCorpusWaveHydrator.hydrateBatchInputSpecs(batch1, {
        sprintId: runtimePlan.sprint_id,
        bridge,
        packSharedFiles: extraShared,
        existingFileSpecs: preExisting,
        opts: { ...opts, packName },
      });
      fileSpecs = [...preExisting, ...hyd.fileSpecs];
    }

    const promptHint = detected.preNormalized ? String(src.prompt || batch1.prompt || "") : String(batch1.prompt || "");
    const gearHint = detected.preNormalized && src.gear && src.gear !== "NONE" ? src.gear : batch1.gear;
    const seedSprintState = SprintCorpusWaveHydrator.buildSeedSprintState(cleanManifest, {
      plan: runtimePlan,
      prompt: promptHint,
      gear: gearHint,
      packName,
      fileSpecs,
      shouldSend: reqSend,
    });
    return {
      isPreSeededSprint: true,
      manifest: cleanManifest,
      plan: runtimePlan,
      seedSprintState,
      fileSpecs,
      prompt: seedSprintState.handoffPrompt,
      gear: seedSprintState.gear,
      shouldSend: seedSprintState.shouldSend,
      spawnMode: "same_window_tab",
      packName,
      sprintId: runtimePlan.sprint_id,
    };
  }
}
