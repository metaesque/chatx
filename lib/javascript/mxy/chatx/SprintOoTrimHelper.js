/** Dispatches 1-file OO-Trim turns, sibling write auth, and Turn-24 gates. */

import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintContextGate } from "./SprintContextGate.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";
import { SprintRepairPromotionGuard } from "./SprintRepairPromotionGuard.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const CODE_EXT_GROUPS = Object.freeze({
  py: new Set([".py"]),
  js: new Set([".js", ".mjs", ".cjs"]),
});

function _extOf(relPath = "") {
  const leaf = String(relPath || "").split("/").pop() || "";
  const dot = leaf.lastIndexOf(".");
  return dot >= 0 ? leaf.slice(dot).toLowerCase() : "";
}

function _dirOf(relPath = "") {
  const clean = SprintPlanReducer.normalizeRelPath(relPath);
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(0, idx) : "";
}

function _buildSkipOoSelfProxy(self) {
  return new Proxy(self, {
    get(target, prop) {
      if (prop === "bridge") {
        const liveBridge = target.bridge;
        if (!liveBridge || typeof liveBridge.runTests !== "function") return liveBridge;
        return new Proxy(liveBridge, {
          get(bTarget, bProp) {
            if (bProp === "runTests") {
              return (opts = {}) => {
                const src = opts && typeof opts === "object" ? opts : {};
                const hasExplicit =
                  src.skipOoGranularity !== undefined || src.skip_oo_granularity !== undefined;
                const isStage4 = Boolean(
                  src.allProjects ||
                    src.all ||
                    src.batchId === "final_all" ||
                    target.state?.inFinalAllGate
                );
                return liveBridge.runTests(
                  hasExplicit ? src : { ...src, skipOoGranularity: !isStage4 }
                );
              };
            }
            const bVal = bTarget[bProp];
            return typeof bVal === "function" ? bVal.bind(bTarget) : bVal;
          },
        });
      }
      const val = target[prop];
      return typeof val === "function" ? val.bind(target) : val;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

/** Coordinates 1-file OO-Trim turns, sibling write auth, and Turn-24 gates. */
export class SprintOoTrimHelper {
  /** Reset per-batch OO-Trim tracking fields on SprintController state. */
  static resetOoTrimState(state) {
    if (!state || typeof state !== "object") return;
    Object.assign(state, {
      inOoTrim: false,
      ooTrimTargetRel: null,
      pendingOoDebtItems: [],
      ooTrimAttemptedFiles: [],
      authorizedOoTrimFiles: [],
    });
  }

  /** Normalize structured oo_debt_items returned by HTTP 200 POST /ingest. */
  static normalizeOoDebtItems(ingestData = null) {
    const rawList = Array.isArray(ingestData)
      ? ingestData
      : Array.isArray(ingestData?.oo_debt_items)
      ? ingestData.oo_debt_items
      : [];
    const out = [];
    const seenLow = new Set();
    for (const raw of rawList) {
      const relPath = SprintPlanReducer.normalizeRelPath(raw?.rel_path || raw?.relPath || "");
      const low = relPath.toLowerCase();
      if (!relPath || !SprintPlanReducer.isSafeRelPath(relPath) || seenLow.has(low)) continue;
      seenLow.add(low);
      const fileLines = Math.max(0, Math.trunc(Number(raw?.file_lines ?? raw?.fileLines) || 0));
      const lineCeiling = Math.max(
        1,
        Math.trunc(Number(raw?.line_ceiling ?? raw?.lineCeiling) || 750)
      );
      const methodLineCeiling = Math.max(
        1,
        Math.trunc(Number(raw?.method_line_ceiling ?? raw?.methodLineCeiling) || 110)
      );
      const excessLines = Math.max(
        0,
        Math.trunc(
          Number(raw?.excess_lines ?? raw?.excessLines) || Math.max(0, fileLines - lineCeiling)
        )
      );
      const mirror =
        SprintPlanReducer.normalizeRelPath(raw?.test_mirror_rel || raw?.testMirrorRel || "") ||
        SprintPlanReducer.deriveTestMirrorPath(relPath) ||
        "";
      const codes = Array.isArray(raw?.codes)
        ? raw.codes.map((c) => String(c || "")).filter(Boolean)
        : [];
      const violations = Array.isArray(raw?.violations) ? raw.violations : [];
      const message = String(
        raw?.message || violations.map((v) => v?.message).filter(Boolean).join("; ") || ""
      ).trim();
      out.push({
        relPath,
        fileLines,
        lineCeiling,
        methodLineCeiling,
        excessLines,
        codes,
        testMirrorRel: mirror,
        violations,
        message,
      });
    }
    return out;
  }

  /** Derive allowed sibling collaborator directory, extension, and mirror. */
  static deriveSiblingScope(targetRel = "") {
    const clean = SprintPlanReducer.normalizeRelPath(targetRel);
    const parts = clean.split("/");
    const proj = parts[0] || "";
    const ext = _extOf(clean);
    const extSet = ext === ".py" ? CODE_EXT_GROUPS.py : CODE_EXT_GROUPS.js;
    const siblingDirs = new Set();
    const directDir = _dirOf(clean);
    if (directDir) siblingDirs.add(directDir);
    if (parts.length >= 3 && parts[1] === "ext" && proj && extSet === CODE_EXT_GROUPS.js) {
      siblingDirs.add(`${proj}/lib/javascript/mxy/${proj}`);
    }
    return {
      targetRel: clean,
      project: proj,
      allowedExts: extSet,
      siblingDirs,
      targetTestMirror: SprintPlanReducer.deriveTestMirrorPath(clean) || "",
    };
  }

  /** Record post-ingest OO debt items and verify non-noop repair writes. */
  static verifyPromotionAndRecordDebt(ctrl, ingestData = null, actionableBlocks = []) {
    const wasOoTrim = Boolean(ctrl?.state?.inOoTrim);
    const proxyCtrl =
      wasOoTrim && !ctrl?.state?.inTestRepair
        ? { ...ctrl, state: { ...ctrl.state, inTestRepair: true } }
        : ctrl;
    const check = SprintRepairPromotionGuard.verifyRepairPromotion(
      proxyCtrl,
      ingestData,
      actionableBlocks
    );
    if (!check.ok || !ctrl?.state) return check;

    const freshItems = SprintOoTrimHelper.normalizeOoDebtItems(ingestData);
    const freshByLow = new Map(freshItems.map((it) => [it.relPath.toLowerCase(), it]));
    const attemptedLow = new Set(
      (ctrl.state.ooTrimAttemptedFiles || []).map((p) =>
        SprintPlanReducer.normalizeRelPath(p).toLowerCase()
      )
    );
    const writtenLow = new Set(
      (Array.isArray(ingestData?.written_files) ? ingestData.written_files : []).map((p) =>
        SprintPlanReducer.normalizeRelPath(p).toLowerCase()
      )
    );
    const prevQueue = Array.isArray(ctrl.state.pendingOoDebtItems)
      ? ctrl.state.pendingOoDebtItems
      : [];
    const nextQueue = [];
    const queuedLow = new Set();
    for (const prev of prevQueue) {
      const low = String(prev?.relPath || "").toLowerCase();
      if (!low || attemptedLow.has(low)) continue;
      if (writtenLow.has(low) && !freshByLow.has(low)) continue;
      queuedLow.add(low);
      nextQueue.push(freshByLow.get(low) || prev);
    }
    for (const item of freshItems) {
      const low = item.relPath.toLowerCase();
      if (!attemptedLow.has(low) && !queuedLow.has(low)) {
        queuedLow.add(low);
        nextQueue.push(item);
      }
    }
    ctrl.state.pendingOoDebtItems = nextQueue;
    if (wasOoTrim) {
      ctrl.state.inOoTrim = false;
      ctrl.state.ooTrimTargetRel = null;
    }
    return check;
  }

  /** Select the single next untrimmed overweight file for 1-file OO-Trim. */
  static selectNextOoTrimTarget(ctrl, ingestData = null) {
    if (!ctrl?.state || ctrl.state.inFinalAllGate) return null;
    if (ingestData && Array.isArray(ingestData.oo_debt_items)) {
      const incoming = SprintOoTrimHelper.normalizeOoDebtItems(ingestData);
      const attemptedLow = new Set(
        (ctrl.state.ooTrimAttemptedFiles || []).map((p) =>
          SprintPlanReducer.normalizeRelPath(p).toLowerCase()
        )
      );
      const merged = [...(ctrl.state.pendingOoDebtItems || [])];
      for (const item of incoming) {
        const low = item.relPath.toLowerCase();
        if (attemptedLow.has(low)) continue;
        const existIdx = merged.findIndex((x) => String(x?.relPath || "").toLowerCase() === low);
        if (existIdx >= 0) merged[existIdx] = item;
        else merged.push(item);
      }
      ctrl.state.pendingOoDebtItems = merged;
    }
    const attemptedLow = new Set(
      (ctrl.state.ooTrimAttemptedFiles || []).map((p) =>
        SprintPlanReducer.normalizeRelPath(p).toLowerCase()
      )
    );
    const eligible = (ctrl.state.pendingOoDebtItems || []).filter(
      (it) => it?.relPath && !attemptedLow.has(it.relPath.toLowerCase())
    );
    if (eligible.length === 0) return null;
    eligible.sort((a, b) => b.excessLines - a.excessLines || b.fileLines - a.fileLines);
    return eligible[0];
  }

  /** Build a zero-backtick 1-file OO-Trim prompt via PromptCatalog. */
  static buildOoTrimPrompt(debtItem, opts = {}) {
    const gear = String(opts.gear || "MED").trim().toUpperCase() || "MED";
    const batchId = String(opts.batchId || "current").trim() || "current";
    const scope = SprintOoTrimHelper.deriveSiblingScope(debtItem.relPath);
    const sibDirs = Array.from(scope.siblingDirs).join(" or ") || _dirOf(debtItem.relPath);
    const diagLines =
      Array.isArray(debtItem.violations) && debtItem.violations.length > 0
        ? debtItem.violations.map(
            (v, i) =>
              `${i + 1}. ${debtItem.relPath}:${Math.max(1, Number(v?.line) || 1)} - [${
                v?.code || "OO_DEBT"
              }] ${String(v?.message || "").replace(/\x60/g, "'")}`
          )
        : [`1. ${debtItem.relPath}:1 - ${debtItem.message || "Exceeds 750L/110L OO ceiling"}`];
    const pfContract = String(opts.preflightContract || "").replace(/\x60/g, "'").trim();
    const debtSummary = pfContract
      ? `${diagLines.join("\n")}\n\n${pfContract}`
      : diagLines.join("\n");
    const mirrorNote = scope.targetTestMirror
      ? `and update ${scope.targetTestMirror} only if public seams moved`
      : "mandatory 1:1 TestClass mirror";
    return PromptCatalog.renderSection("sprint_oo_trim", "One-File OO-Trim Turn", {
      GEAR: gear,
      BATCH_ID: batchId,
      TARGET_REL: debtItem.relPath,
      CURRENT_LINES: debtItem.fileLines,
      MAX_LINES: debtItem.lineCeiling,
      DEBT_SUMMARY: debtSummary,
      SIBLING_SCOPE_NOTE: `${sibDirs}/`,
      TEST_MIRROR_NOTE: mirrorNote,
    })
      .replace(/\x60/g, "'")
      .trim();
  }

  /** Hydrate ONLY the single overweight file from disk for an OO-Trim turn. */
  static async hydrateSingleOverweightFile(ctrl, targetRel, opts = {}) {
    const cleanRel = SprintPlanReducer.normalizeRelPath(targetRel);
    if (!cleanRel || !ctrl) return { fileSpecs: [], preflightContract: "" };
    const prov = opts.provenance || {};
    const sprintId = String(ctrl.state?.plan?.sprint_id || "sp").trim();
    const batchId = String(opts.batchId || ctrl.getCurrentBatch?.()?.id || "trim").trim();
    const packName = SprintPlanReducer.formatSprintPackName(sprintId, `${batchId}_trim`, {
      maxChars: 20,
    });
    let fileSpecs = [];
    if (typeof ctrl.bridge?.packFiles === "function") {
      try {
        const pRes = await ctrl.bridge.packFiles({
          files: [cleanRel],
          mode: "pack",
          packName,
          ...prov,
        });
        if (pRes?.ok && Array.isArray(pRes.data?.file_specs)) {
          fileSpecs = SprintBatchHydrator.registerHydratedSpecs(pRes.data.file_specs, {
            injector: ctrl.injector || null,
            compactionGuard: ctrl.compactionGuard || null,
          });
        }
      } catch (_) {}
    } else if (typeof ctrl.bridge?.readFiles === "function") {
      try {
        const rRes = await ctrl.bridge.readFiles({ files: [cleanRel], ...prov });
        if (rRes?.ok && rRes.data) {
          fileSpecs = SprintBatchHydrator.extractReadPackSpecs(rRes.data, {
            injector: ctrl.injector || null,
            compactionGuard: ctrl.compactionGuard || null,
          });
        }
      } catch (_) {}
    }
    let preflightContract = "";
    if (typeof ctrl.bridge?.batchPreflight === "function") {
      try {
        const pfRes = await ctrl.bridge.batchPreflight({
          files: [cleanRel],
          batchId,
          gear: opts.gear || "MED",
          ...prov,
        });
        if (pfRes?.ok && typeof pfRes.data?.contract_markdown === "string") {
          preflightContract = pfRes.data.contract_markdown;
        }
      } catch (_) {}
    }
    return { fileSpecs, preflightContract };
  }

  /** Ensure an outbound oo_trim step hydrates ONLY its single target file. */
  static async hydrateOoTrimStepIfNeeded(ctrl, step, provenance = {}, batchId = "") {
    if (!step || step.ooTrimHydrated) return step;
    const targetRel = step.ooTrimTargetRel || ctrl?.state?.ooTrimTargetRel || "";
    if (!targetRel) return { ...step, ooTrimHydrated: true, hydratedBatchId: batchId };
    const { fileSpecs } = await SprintOoTrimHelper.hydrateSingleOverweightFile(ctrl, targetRel, {
      provenance,
      batchId,
      gear: step.gear || "MED",
    });
    return { ...step, fileSpecs, ooTrimHydrated: true, hydratedBatchId: batchId };
  }

  /** Check Turn-24/28 or context gate before sending automated repair turns. */
  static async checkPreRepairContextGate(ctrl, opts = {}) {
    if (!ctrl || ctrl.state?.inFinalAllGate || ctrl.state?.singleTurnContextLease) {
      return { handedOff: false, gated: false };
    }
    const needsAdapter =
      typeof ctrl.hasPlan !== "function" || typeof ctrl.getRemainingBatches !== "function";
    const effCtrl = needsAdapter
      ? Object.create(ctrl, {
          hasPlan: {
            value: () =>
              typeof ctrl.hasPlan === "function"
                ? ctrl.hasPlan()
                : Boolean(ctrl.state?.plan || ctrl.getCurrentBatch?.()),
          },
          getRemainingBatches: {
            value: () => {
              if (typeof ctrl.getRemainingBatches === "function") {
                return ctrl.getRemainingBatches();
              }
              if (Array.isArray(ctrl.state?.plan?.batches)) return ctrl.state.plan.batches;
              const cur = ctrl.getCurrentBatch?.();
              return cur ? [cur] : [];
            },
          },
        })
      : ctrl;
    await SprintHandoffRecoveryHelper.drainSettledBlocksBeforeContextGate(effCtrl, opts);
    if (!SprintContextGate.isOverContextGate(effCtrl, opts)) {
      return {
        handedOff: false,
        gated: false,
        leaseGranted: Boolean(effCtrl.state?.intraBatchTurnLeaseActive),
      };
    }
    return await SprintContextGate.maybeAutoHandoffBeforeRepair(effCtrl, opts);
  }

  /** Dispatch a bounded 1-file OO-Trim turn when untrimmed OO debt exists. */
  static async evaluatePostIngestOoTrim(ctrl, ingestData = null, opts = {}) {
    const item = SprintOoTrimHelper.selectNextOoTrimTarget(ctrl, ingestData);
    if (!item) return null;
    const gear = String(opts.gear || "MED").trim().toUpperCase() || "MED";
    const curBatch = ctrl.getCurrentBatch?.() || null;
    const batchId = curBatch?.id || "batch";
    const gateRes = await SprintOoTrimHelper.checkPreRepairContextGate(ctrl, {
      prefixNote: `OO-Trim needed on ${item.relPath}`,
      outboundKind: "oo_trim",
    });
    if (gateRes.gated) return { gated: true, handedOff: gateRes.handedOff, nextStep: null };

    const attempted = Array.isArray(ctrl.state.ooTrimAttemptedFiles)
      ? ctrl.state.ooTrimAttemptedFiles
      : [];
    const low = item.relPath.toLowerCase();
    if (!attempted.includes(low)) attempted.push(low);
    ctrl.state.ooTrimAttemptedFiles = attempted;
    ctrl.state.pendingOoDebtItems = (ctrl.state.pendingOoDebtItems || []).filter(
      (x) => String(x?.relPath || "").toLowerCase() !== low
    );
    ctrl.state.inOoTrim = true;
    ctrl.state.ooTrimTargetRel = item.relPath;

    const { fileSpecs, preflightContract } = await SprintOoTrimHelper.hydrateSingleOverweightFile(
      ctrl,
      item.relPath,
      { provenance: opts.provenance || {}, batchId, gear }
    );
    const prompt = SprintOoTrimHelper.buildOoTrimPrompt(item, {
      gear,
      batchId,
      preflightContract,
    });
    ctrl._persistState?.();
    ctrl.onNotify?.(
      `✂️ Soft-committed ${item.relPath} (${item.fileLines}L) - dispatching 1-file [${gear}] OO-Trim turn...`,
      false
    );
    return {
      gated: false,
      handedOff: false,
      nextStep: {
        type: "SEND_OUTBOUND",
        gear,
        prompt,
        fileSpecs,
        outboundKind: "oo_trim",
        ooTrimTargetRel: item.relPath,
        ooTrimHydrated: true,
        hydratedBatchId: batchId,
      },
    };
  }

  /** Validate OO-Trim writes: target file + <=1 sibling collaborator + test. */
  static validateOoTrimWriteTargets(ctrl, actionableBlocks = []) {
    const targetRel = SprintPlanReducer.normalizeRelPath(ctrl?.state?.ooTrimTargetRel || "");
    if (!ctrl?.state?.inOoTrim || !targetRel) {
      return SprintRepairPromotionGuard.validateRepairWriteTargets(ctrl, actionableBlocks);
    }
    const scope = SprintOoTrimHelper.deriveSiblingScope(targetRel);
    const targetLow = scope.targetRel.toLowerCase();
    const targetMirrorLow = scope.targetTestMirror.toLowerCase();
    const curBatch = ctrl.getCurrentBatch?.() || null;
    const batchExpectedLow = new Set(
      (curBatch?.expected_files || [])
        .map((p) => SprintPlanReducer.normalizeRelPath(p).toLowerCase())
        .filter(Boolean)
    );
    const allowedExistingLow = new Set([
      targetLow,
      ...(targetMirrorLow ? [targetMirrorLow] : []),
      ...batchExpectedLow,
    ]);
    const newSiblings = [];
    const newMirrors = [];
    const unauthorized = [];

    for (const blk of Array.isArray(actionableBlocks) ? actionableBlocks : []) {
      const filePaths = (blk?.filePaths || [])
        .map((p) => SprintPlanReducer.normalizeRelPath(p))
        .filter(Boolean);
      const patchSet = new Set(
        (blk?.patchPaths || [])
          .map((p) => SprintPlanReducer.normalizeRelPath(p).toLowerCase())
          .filter(Boolean)
      );
      for (const pLow of patchSet) {
        if (!allowedExistingLow.has(pLow)) {
          unauthorized.push(`${pLow} (PATCH outside 1-file OO-Trim scope ${scope.targetRel})`);
        }
      }
      for (const clean of filePaths) {
        const low = clean.toLowerCase();
        if (patchSet.has(low) || allowedExistingLow.has(low)) continue;
        const leaf = clean.split("/").pop() || "";
        const ext = _extOf(clean);
        const dir = _dirOf(clean);
        const isTest = /\/tests\//.test(`/${clean}`) && /^Test[A-Za-z0-9_$]/.test(leaf);
        if (isTest) {
          if (!newMirrors.includes(clean)) newMirrors.push(clean);
          continue;
        }
        if (scope.siblingDirs.has(dir) && scope.allowedExts.has(ext) && leaf !== "__init__.py") {
          if (!newSiblings.includes(clean)) newSiblings.push(clean);
          continue;
        }
        unauthorized.push(`${clean} (must be in ${Array.from(scope.siblingDirs).join(" or ")})`);
      }
    }

    if (newSiblings.length > 1) {
      unauthorized.push(
        `extracted ${newSiblings.length} new collaborators (${newSiblings.join(", ")}); max 1 allowed`
      );
    }
    const expectedSiblingMirror =
      newSiblings.length === 1 ? SprintPlanReducer.deriveTestMirrorPath(newSiblings[0]) || "" : "";
    for (const mRel of newMirrors) {
      if (!expectedSiblingMirror || mRel.toLowerCase() !== expectedSiblingMirror.toLowerCase()) {
        unauthorized.push(
          `${mRel} (does not match 1:1 TestClass ${expectedSiblingMirror || "none"})`
        );
      }
    }
    if (newSiblings.length === 1 && expectedSiblingMirror && newMirrors.length === 0) {
      unauthorized.push(`missing mandatory 1:1 TestClass ${expectedSiblingMirror} for ${newSiblings[0]}`);
    }
    if (unauthorized.length > 0) {
      return {
        ok: false,
        authorizedCallerTests: [],
        unauthorized,
        error: `OO-Trim write rejected: ${unauthorized.join("; ")}.`,
      };
    }
    const authTrim = [...newSiblings, ...newMirrors];
    if (authTrim.length > 0 && ctrl?.state) {
      const cur = Array.isArray(ctrl.state.authorizedOoTrimFiles)
        ? ctrl.state.authorizedOoTrimFiles
        : [];
      for (const rel of authTrim) if (!cur.includes(rel)) cur.push(rel);
      ctrl.state.authorizedOoTrimFiles = cur;
    }
    return {
      ok: true,
      authorizedCallerTests: newMirrors,
      authorizedOoTrimFiles: authTrim,
      unauthorized: [],
    };
  }

  /** Ensure prototype hooks are installed without mutating bridge instances. */
  static armIntermediateBatchRunTests(ctrl) {
    SprintOoTrimHelper.ensureControllerHooks(ctrl);
  }

  /** Install non-mutating post-ingest OO-Trim and intermediate test hooks. */
  static ensureControllerHooks(ctrl) {
    const proto = ctrl?.constructor?.prototype;
    if (!proto) return;
    if (
      typeof proto._runCurrentBatchTestsStep === "function" &&
      !proto._ooBatchTestsHooked
    ) {
      const origRunBatch = proto._runCurrentBatchTestsStep;
      proto._runCurrentBatchTestsStep = async function _runBatchTestsSkipOo(...args) {
        return await origRunBatch.apply(_buildSkipOoSelfProxy(this), args);
      };
      proto._ooBatchTestsHooked = true;
    }
    if (
      typeof proto._continueAfterVerifiedIngest === "function" &&
      !proto._ooTrimHooked
    ) {
      const origContinue = proto._continueAfterVerifiedIngest;
      proto._continueAfterVerifiedIngest = async function _continueWithOoTrim(block, ingestData) {
        const hasDebt =
          !this.state?.inFinalAllGate &&
          !ingestData?.has_incomplete_parts &&
          !(Array.isArray(ingestData?.pending_parts) && ingestData.pending_parts.length > 0) &&
          Boolean(SprintOoTrimHelper.selectNextOoTrimTarget(this, ingestData));
        const cleanIngest =
          hasDebt && ingestData?.test_result ? { ...ingestData, test_result: null } : ingestData;
        const nextStep = await origContinue.call(this, block, cleanIngest);
        if (hasDebt && nextStep && nextStep.type === "RUN_BATCH_TESTS") {
          const trimOut = await SprintOoTrimHelper.evaluatePostIngestOoTrim(this, ingestData);
          if (trimOut?.gated) return null;
          if (trimOut?.nextStep) return trimOut.nextStep;
        }
        return nextStep;
      };
      proto._ooTrimHooked = true;
    }
  }
}
