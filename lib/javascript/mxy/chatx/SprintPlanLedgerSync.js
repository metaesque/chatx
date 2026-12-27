/** Syncs sprint plan batches, manual actions, and null-batch fallbacks. */

import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";
import { SprintUpdateNormalizer } from "../core/sprint/SprintUpdateNormalizer.js";
import { SprintSettlementRechecker } from "./SprintSettlementRechecker.js";

/** Reconciles server sprint ledgers, SPRINT_UPDATE, and batch fallbacks. */
export class SprintPlanLedgerSync {
  /** Deduplicate and merge manual actions by normalized title or command. */
  static dedupeManualActions(...actionLists) {
    const out = [];
    const byTitle = new Map();
    const byCmd = new Map();
    for (const raw of actionLists.flatMap((l) => (Array.isArray(l) ? l : []))) {
      const norm = SprintPlanReducer.normalizeManualAction(raw);
      if (!norm) continue;
      const tKey = norm.title.replace(/\s+/g, " ").trim().toLowerCase();
      const cKey = norm.command.replace(/\s+/g, " ").trim().toLowerCase();
      const hit = byTitle.get(tKey) || (cKey ? byCmd.get(cKey) : null);
      if (hit) {
        if (!hit.command && norm.command) {
          hit.command = norm.command;
          if (cKey) byCmd.set(cKey, hit);
        }
        if (!hit.note && norm.note) hit.note = norm.note;
        continue;
      }
      const entry = { title: norm.title, command: norm.command, note: norm.note };
      out.push(entry);
      byTitle.set(tKey, entry);
      if (cKey) byCmd.set(cKey, entry);
    }
    return out;
  }

  /** Collect batch files credited via ingest, external writes, or parts. */
  static collectCreditedBatchFiles(ctrl, curBatch) {
    const out = [];
    const seenLow = new Set();
    const addRel = (raw) => {
      const clean = SprintPlanReducer.normalizeRelPath(String(raw || ""));
      const low = clean.toLowerCase();
      if (clean && !seenLow.has(low)) {
        seenLow.add(low);
        out.push(clean);
      }
    };
    for (const f of ctrl?.state?.verifiedBatchFiles || []) addRel(f);
    for (const w of curBatch?.external_writes || []) {
      addRel(typeof w === "string" ? w : w?.sha256 !== null ? w?.rel_path : "");
    }
    const activeSid = String(ctrl?.state?.plan?.sprint_id || "").trim().toLowerCase();
    const activeBid = String(curBatch?.id || "").trim().toLowerCase();
    const receipts = [
      ...(curBatch?.assembled_part_receipts || []),
      ...(ctrl?.state?.assembledPartReceipts || []),
      ...(ctrl?.state?.assembled_part_receipts || []),
    ];
    for (const rec of receipts) {
      const rSid = String(rec?.sprint_id || "").trim().toLowerCase();
      const rBid = String(rec?.batch_id || "").trim().toLowerCase();
      const scopeOk = (!rSid || !activeSid || rSid === activeSid) && (!rBid || !activeBid || rBid === activeBid);
      if (rec?.rel_path && Number(rec.total_parts) >= 2 && scopeOk) addRel(rec.rel_path);
    }
    return out;
  }

  /** Hydrate applied and rejected SPRINT_UPDATE sets on a controller. */
  static ensureUpdateBlockSets(ctrl) {
    if (!ctrl || typeof ctrl !== "object") return { appliedSet: new Set(), rejectedMap: new Map() };
    if (!(ctrl._appliedSprintUpdateBlockIds instanceof Set)) ctrl._appliedSprintUpdateBlockIds = new Set();
    for (const bid of ctrl.state?.appliedSprintUpdateBlockIds || []) {
      if (bid) ctrl._appliedSprintUpdateBlockIds.add(String(bid));
    }
    if (!(ctrl._rejectedSprintUpdateBlocks instanceof Map)) ctrl._rejectedSprintUpdateBlocks = new Map();
    for (const [bid, msg] of Object.entries(ctrl.state?.rejectedSprintUpdateBlocks || {})) {
      if (bid && msg && !ctrl._appliedSprintUpdateBlockIds.has(bid)) {
        ctrl._rejectedSprintUpdateBlocks.set(bid, String(msg));
      }
    }
    return { appliedSet: ctrl._appliedSprintUpdateBlockIds, rejectedMap: ctrl._rejectedSprintUpdateBlocks };
  }

  /** Persist applied and rejected SPRINT_UPDATE sets to controller state. */
  static persistUpdateBlockSets(ctrl) {
    if (!ctrl?.state || typeof ctrl.state !== "object") return;
    const { appliedSet, rejectedMap } = SprintPlanLedgerSync.ensureUpdateBlockSets(ctrl);
    ctrl.state.appliedSprintUpdateBlockIds = Array.from(appliedSet);
    ctrl.state.rejectedSprintUpdateBlocks = Object.fromEntries(rejectedMap);
  }

  /** Validate and apply one SPRINT_UPDATE payload idempotently to plan. */
  static applySingleUpdateIdempotent(plan, rawUpd, ctrlState) {
    let parsedObj = rawUpd;
    if (typeof rawUpd === "string") {
      try {
        parsedObj = JSON.parse(rawUpd);
      } catch (err) {
        return { plan, changed: false, ok: false, error: `Invalid JSON in [SPRINT_UPDATE]: ${err?.message || String(err)}` };
      }
    }
    const v = SprintPlanReducer.validateUpdate(parsedObj);
    if (!v.ok || !v.update) return { plan, changed: false, ok: false, error: v.error || "Invalid [SPRINT_UPDATE] schema." };
    const upd = v.update;
    let changed = false;
    if (Array.isArray(upd.append_manual_actions) && upd.append_manual_actions.length > 0 && ctrlState) {
      const prevJson = JSON.stringify(ctrlState.manualActions || []);
      ctrlState.manualActions = SprintPlanLedgerSync.dedupeManualActions(ctrlState.manualActions || [], upd.append_manual_actions);
      if (JSON.stringify(ctrlState.manualActions) !== prevJson) changed = true;
    }
    if (!plan) return { plan, changed, ok: true, error: null };
    const sig = (arr) => (arr || []).map((b) => `${String(b.id).toLowerCase()}:${(b.expected_files || []).join("|")}`).join(";;");
    const beforeSig = sig(plan.batches);
    const applied = SprintPlanReducer.applyUpdate(plan, upd);
    if (!applied || !applied.ok || !applied.plan) {
      return { plan, changed, ok: false, error: applied?.error || "[SPRINT_UPDATE] rejected." };
    }
    const deduped = SprintUpdateNormalizer.dedupeBatchesById(applied.plan.batches, SprintPlanReducer.normalizeRelPath);
    const dedupedActions = SprintPlanLedgerSync.dedupeManualActions(ctrlState?.manualActions || [], applied.plan.manual_actions || []);
    if (ctrlState) ctrlState.manualActions = dedupedActions;
    const clampedIdx = Math.min(Math.max(0, Number(applied.plan.currentBatchIndex) || 0), Math.max(0, deduped.length - 1));
    const nextPlan = { ...applied.plan, manual_actions: dedupedActions, batches: deduped, currentBatchIndex: clampedIdx };
    return { plan: nextPlan, changed: Boolean(changed || !applied.noop || sig(deduped) !== beforeSig), ok: true, error: null };
  }

  /** Reconcile plan batches, receipts, and actions from serverLedger. */
  static syncBatchesFromServerLedger(ctrl, serverLedger) {
    if (!serverLedger || typeof serverLedger !== "object" || !ctrl?.state?.plan) return false;
    let changed = false;
    if (
      Array.isArray(serverLedger.assembled_part_receipts) &&
      JSON.stringify(serverLedger.assembled_part_receipts) !== JSON.stringify(ctrl.state.assembledPartReceipts || [])
    ) {
      ctrl.state.assembledPartReceipts = serverLedger.assembled_part_receipts.slice();
      changed = true;
    }
    const mergedActs = SprintPlanLedgerSync.dedupeManualActions(
      ctrl.state.manualActions || [],
      ctrl.state.plan.manual_actions || [],
      serverLedger.manual_actions || []
    );
    if (
      JSON.stringify(mergedActs) !== JSON.stringify(ctrl.state.manualActions || []) ||
      JSON.stringify(ctrl.state.plan.manual_actions || []) !== JSON.stringify(mergedActs)
    ) {
      ctrl.state.manualActions = mergedActs;
      ctrl.state.plan = { ...ctrl.state.plan, manual_actions: mergedActs };
      changed = true;
    }
    const srvBatches = SprintUpdateNormalizer.dedupeBatchesById(serverLedger.batches || [], SprintPlanReducer.normalizeRelPath);
    if (srvBatches.length === 0) return changed;
    const allPlan = SprintUpdateNormalizer.dedupeBatchesById(ctrl.state.plan.batches || [], SprintPlanReducer.normalizeRelPath);
    const leadingZero = allPlan.filter((b) => b && (b.synthetic || b.id === "0"));
    const planReal = allPlan.filter((b) => b && !(b.synthetic || b.id === "0"));
    const rawByBid = new Map((serverLedger.batches || []).filter(Boolean).map((b) => [String(b.id || "").trim().toLowerCase(), b]));
    const doneLow = new Set((ctrl.state.completedBatchIds || []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));
    const sig = (arr) => arr.map((b) => `${String(b.id).toLowerCase()}:${String(b.status || "").toUpperCase()}:${(b.expected_files || []).join("|")}:${(b.external_writes || []).length}`).join(";;");
    const syncedReal = srvBatches.map((sb, idx) => {
      const lowId = String(sb.id || "").trim().toLowerCase();
      const prev = planReal.find((eb) => String(eb.id || "").trim().toLowerCase() === lowId) || null;
      const rawSrv = rawByBid.get(lowId) || sb;
      const v = SprintPlanReducer.validateBatchSpec(
        { id: prev?.id || sb.id, title: sb.title, gear: sb.gear, expected_files: sb.expected_files, run_tests: sb.run_tests, prompt: sb.prompt },
        `ledger[${idx}]`
      );
      const spec = v.ok && v.batch
        ? v.batch
        : { id: String(prev?.id || sb.id), title: String(sb.title || sb.id), gear: sb.gear || "MED", expected_files: (sb.expected_files || []).slice(), run_tests: sb.run_tests !== false, prompt: String(sb.prompt || "") };
      const extW = Array.isArray(rawSrv.external_writes) ? rawSrv.external_writes : prev?.external_writes;
      const prevSt = String(prev?.status || "").trim().toUpperCase();
      const srvSt = String(rawSrv.status || "").trim().toUpperCase();
      const isDone = prevSt === "DONE" || prevSt === "COMPLETED" || srvSt === "DONE" || srvSt === "COMPLETED" || doneLow.has(lowId);
      const rawSt = isDone ? "DONE" : prevSt === "SKIPPED" || srvSt === "SKIPPED" ? "SKIPPED" : srvSt || prevSt;
      if (rawSt === "DONE" && Array.isArray(ctrl.state.completedBatchIds) && !ctrl.state.completedBatchIds.includes(spec.id)) {
        ctrl.state.completedBatchIds.push(spec.id);
      }
      const inFiles = Array.isArray(rawSrv.input_files) ? rawSrv.input_files : prev?.input_files;
      const hook = rawSrv.post_batch_hook || prev?.post_batch_hook;
      return {
        ...(prev || {}),
        ...spec,
        ...(rawSt ? { status: rawSt } : {}),
        ...(Array.isArray(inFiles) ? { input_files: inFiles } : {}),
        ...(hook ? { post_batch_hook: hook } : {}),
        ...(Array.isArray(extW) ? { external_writes: extW } : {}),
      };
    });
    const nextBatches = SprintUpdateNormalizer.dedupeBatchesById([...leadingZero, ...syncedReal], SprintPlanReducer.normalizeRelPath);
    const curIdx = Number(ctrl.state.plan.currentBatchIndex) || 0;
    const srvCur = Number.isInteger(serverLedger.current_batch_index) ? serverLedger.current_batch_index + leadingZero.length : curIdx;
    let nextCur = Math.min(Math.max(0, srvCur), Math.max(0, nextBatches.length - 1));
    while (nextCur < nextBatches.length && ["DONE", "COMPLETED", "SKIPPED"].includes(String(nextBatches[nextCur]?.status || "").toUpperCase())) {
      nextCur += 1;
    }
    if (nextCur >= nextBatches.length && nextBatches.length > 0 && !syncedReal.every((b) => ["DONE", "COMPLETED", "SKIPPED"].includes(String(b.status || "").toUpperCase()))) {
      nextCur = Math.max(0, nextBatches.findIndex((b) => b && !(b.synthetic || b.id === "0") && !["DONE", "COMPLETED", "SKIPPED"].includes(String(b.status || "").toUpperCase())));
    }
    if (sig(syncedReal) === sig(planReal) && allPlan.length === (ctrl.state.plan.batches || []).length && nextCur === curIdx) {
      return changed;
    }
    ctrl.state.plan = { ...ctrl.state.plan, batches: nextBatches, currentBatchIndex: nextCur };
    const curB = ctrl.getCurrentBatch?.() || nextBatches[ctrl.state.plan.currentBatchIndex];
    if (curB) ctrl.state.verifiedBatchFiles = SprintPlanLedgerSync.collectCreditedBatchFiles(ctrl, curB);
    return true;
  }

  /** Union-merge DONE and SKIPPED batches monotonically across plan and server ledger. */
  static reconcileMonotonicDoneBatches(plan, completedBatchIds = [], serverLedger = null, opts = {}) {
    const completedSet = new Set();
    const skippedSet = new Set();
    const orderedCompleted = [];
    const orderedSkipped = [];
    const addDone = (rawId) => {
      const id = String(rawId || "").trim();
      const low = id.toLowerCase();
      if (!low || low === "0" || completedSet.has(low)) return;
      completedSet.add(low);
      orderedCompleted.push(id);
    };
    const addSkip = (rawId) => {
      const id = String(rawId || "").trim();
      const low = id.toLowerCase();
      if (!low || low === "0" || completedSet.has(low) || skippedSet.has(low)) return;
      skippedSet.add(low);
      orderedSkipped.push(id);
    };
    for (const id of Array.isArray(completedBatchIds) ? completedBatchIds : []) addDone(id);
    for (const id of Array.isArray(serverLedger?.completed_batch_ids) ? serverLedger.completed_batch_ids : []) addDone(id);
    for (const id of Array.isArray(serverLedger?.completedBatchIds) ? serverLedger.completedBatchIds : []) addDone(id);
    for (const b of Array.isArray(serverLedger?.batches) ? serverLedger.batches : []) {
      if (!b || b.synthetic || String(b.id) === "0") continue;
      const st = String(b.status || "").trim().toUpperCase();
      if (st === "DONE" || st === "COMPLETED") addDone(b.id);
      else if (st === "SKIPPED") addSkip(b.id);
    }
    for (const id of Array.isArray(opts?.skippedBatchIds) ? opts.skippedBatchIds : []) addSkip(id);
    const rawBatches = Array.isArray(plan?.batches) ? plan.batches : [];
    for (const b of rawBatches) {
      if (!b || b.synthetic || String(b.id) === "0") continue;
      const st = String(b.status || "").trim().toUpperCase();
      if (st === "DONE" || st === "COMPLETED") addDone(b.id);
      else if (st === "SKIPPED") addSkip(b.id);
    }
    let changed = false;
    const nextBatches = rawBatches.map((b) => {
      if (!b || b.synthetic || String(b.id) === "0") return b;
      const low = String(b.id || "").trim().toLowerCase();
      const prevSt = String(b.status || "").trim().toUpperCase();
      const nextSt = completedSet.has(low) ? "DONE" : skippedSet.has(low) ? "SKIPPED" : prevSt;
      if (nextSt && nextSt !== prevSt) changed = true;
      return nextSt ? { ...b, status: nextSt } : { ...b };
    });
    const firstIncompleteIdx = nextBatches.findIndex((b) => {
      if (!b || b.synthetic || String(b.id) === "0") return false;
      const st = String(b.status || "").trim().toUpperCase();
      return st !== "DONE" && st !== "COMPLETED" && st !== "SKIPPED";
    });
    const realBatches = nextBatches.filter((b) => b && !(b.synthetic || String(b.id) === "0"));
    const remainingBatches = realBatches.filter((b) => {
      const st = String(b.status || "").trim().toUpperCase();
      return st !== "DONE" && st !== "COMPLETED" && st !== "SKIPPED";
    });
    const allBatchesDone = realBatches.length > 0 && remainingBatches.length === 0;
    const prevIdx = Math.max(0, Number(plan?.currentBatchIndex) || 0);
    const nextIdx = firstIncompleteIdx >= 0 ? firstIncompleteIdx : nextBatches.length;
    if (nextIdx !== prevIdx) changed = true;
    const nextPlan = plan ? { ...plan, batches: nextBatches, currentBatchIndex: nextIdx } : plan;
    return {
      plan: nextPlan,
      completedBatchIds: orderedCompleted,
      skippedBatchIds: orderedSkipped,
      remainingBatches,
      currentBatchIndex: nextIdx,
      allBatchesDone,
      changed,
    };
  }

  /** Fetch live server ledger, reconcile DONE batches, and build remaining handoff manifest. */
  static async prepareHandoffRemainingManifest(ctrl, opts = {}) {
    if (!ctrl?.state?.plan) return { ok: false, allBatchesDone: false, blocked: false, error: "No active sprint plan to hand off." };
    let serverLedger = opts?.serverLedger || null;
    const sid = String(ctrl.state.plan.sprint_id || "").trim();
    if (!serverLedger && sid && typeof ctrl.bridge?.sprintLedger === "function") {
      try {
        const res = await ctrl.bridge.sprintLedger({ op: "get", sprintId: sid });
        const cand = res?.data?.ledger || res?.data?.sprint || res?.ledger || (res?.data?.sprint_id ? res.data : null);
        if (cand && (!cand.sprint_id || String(cand.sprint_id).trim() === sid)) serverLedger = cand;
      } catch (_) {}
    }
    if (serverLedger) SprintPlanLedgerSync.syncBatchesFromServerLedger(ctrl, serverLedger);
    const rec = SprintPlanLedgerSync.reconcileMonotonicDoneBatches(
      ctrl.state.plan,
      ctrl.state.completedBatchIds || [],
      serverLedger,
      { skippedBatchIds: ctrl.state.skippedBatchIds || [] }
    );
    ctrl.state.plan = rec.plan;
    ctrl.state.completedBatchIds = rec.completedBatchIds;
    if (Array.isArray(ctrl.state.skippedBatchIds) || rec.skippedBatchIds.length > 0) {
      ctrl.state.skippedBatchIds = rec.skippedBatchIds;
    }
    if (rec.changed) {
      ctrl._persistState?.();
      ctrl._emitStateChange?.();
    }
    if (rec.allBatchesDone || rec.remainingBatches.length === 0) {
      return {
        ok: false,
        allBatchesDone: true,
        blocked: true,
        plan: rec.plan,
        completedBatchIds: rec.completedBatchIds,
        error: "All sprint batches are already DONE — continuation handoff blocked.",
      };
    }
    const doneLow = new Set([...rec.completedBatchIds, ...rec.skippedBatchIds].map((x) => String(x || "").trim().toLowerCase()));
    const remainingManifest = SprintPlanReducer.buildRemainingManifest(rec.plan, { startIndex: rec.currentBatchIndex });
    remainingManifest.batches = (remainingManifest.batches || []).filter(
      (b) => b && !doneLow.has(String(b.id || "").trim().toLowerCase())
    );
    if (remainingManifest.batches.length === 0) {
      return {
        ok: false,
        allBatchesDone: true,
        blocked: true,
        plan: rec.plan,
        completedBatchIds: rec.completedBatchIds,
        error: "All sprint batches are already DONE — continuation handoff blocked.",
      };
    }
    return {
      ok: true,
      allBatchesDone: false,
      blocked: false,
      plan: rec.plan,
      remainingManifest,
      completedBatchIds: rec.completedBatchIds,
    };
  }

  /** Synchronize runtime sprint plan batches and manual actions with server. */
  static syncPlanWithServerUpdates(ctrl, sprintUpdates = [], serverLedger = null, opts = null, onBindScope = null) {
    if (!ctrl?.state || !ctrl.hasPlan?.() || !ctrl.state.plan) return false;
    const planSid = String(ctrl.state.plan.sprint_id || "").trim();
    const optSid = opts && typeof opts === "object" && opts.sprintId ? String(opts.sprintId).trim() : "";
    if (optSid && planSid && optSid !== planSid) return false;
    const ledgerSid = serverLedger && typeof serverLedger === "object" ? String(serverLedger.sprint_id || "").trim() : "";
    const ledgerMismatch = Boolean(serverLedger && planSid && ledgerSid && ledgerSid !== planSid);
    const updatesList = Array.isArray(sprintUpdates) ? sprintUpdates : [];
    if (ledgerMismatch && updatesList.length === 0) return false;
    const rawBlockId = String((typeof opts === "string" ? opts : opts?.blockId) || ctrl._pendingManualUpdateBlockId || "").trim();
    ctrl._pendingManualUpdateBlockId = null;
    const { appliedSet, rejectedMap } = SprintPlanLedgerSync.ensureUpdateBlockSets(ctrl);
    const curBatches = ctrl.state.plan.batches || [];
    const dedupedInit = SprintUpdateNormalizer.dedupeBatchesById(curBatches, SprintPlanReducer.normalizeRelPath);
    let changed = dedupedInit.length !== curBatches.length;
    let blockMetaMutated = false;
    if (changed) {
      const nextIdx = Math.min(Math.max(0, Number(ctrl.state.plan.currentBatchIndex) || 0), Math.max(0, dedupedInit.length - 1));
      ctrl.state.plan = { ...ctrl.state.plan, batches: dedupedInit, currentBatchIndex: nextIdx };
    }
    if (!(rawBlockId && appliedSet.has(rawBlockId)) && updatesList.length > 0) {
      let allOk = true;
      let firstError = "";
      for (const rawUpd of updatesList) {
        const res = SprintPlanLedgerSync.applySingleUpdateIdempotent(ctrl.state.plan, rawUpd, ctrl.state);
        ctrl.state.plan = res.plan;
        changed = Boolean(changed || res.changed);
        if (res.ok === false) {
          firstError = firstError || res.error || "Rejected [SPRINT_UPDATE]";
          allOk = false;
        }
      }
      if (rawBlockId) {
        if (allOk) {
          appliedSet.add(rawBlockId);
          rejectedMap.delete(rawBlockId);
        } else {
          rejectedMap.set(rawBlockId, firstError);
        }
        SprintPlanLedgerSync.persistUpdateBlockSets(ctrl);
        blockMetaMutated = true;
      }
    }
    if (SprintPlanLedgerSync.syncBatchesFromServerLedger(ctrl, ledgerMismatch ? null : serverLedger)) changed = true;
    if (changed || blockMetaMutated) {
      onBindScope?.(ctrl);
      ctrl._persistState?.();
      ctrl._emitStateChange?.();
    }
    return changed;
  }

  /** Return the first non-synthetic batch lacking DONE or SKIPPED status, or null. */
  static findFirstIncompleteBatch(ctrl, opts = {}) {
    const plan = ctrl?.state?.plan;
    const batches = Array.isArray(plan?.batches) ? plan.batches : [];
    if (!plan || typeof plan !== "object" || !plan.sprint_id || batches.length === 0) return null;
    const mutateStatus = Boolean(opts?.mutateStatus);
    const allowTestsPassed = Boolean(opts?.allowTestsPassed);
    const completed = new Set(
      (ctrl?.state?.completedBatchIds || []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean)
    );
    const skipped = new Set(
      (ctrl?.state?.skippedBatchIds || []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean)
    );
    for (let idx = 0; idx < batches.length; idx += 1) {
      const b = batches[idx];
      if (!b || b.synthetic || b.id === "0") continue;
      const rawSt = String(b.status || "").trim().toUpperCase();
      const idLow = String(b.id || "").trim().toLowerCase();
      if (rawSt === "DONE" || rawSt === "COMPLETED" || rawSt === "SKIPPED") continue;
      if (idLow && completed.has(idLow)) {
        if (mutateStatus) b.status = "DONE";
        continue;
      }
      if (idLow && skipped.has(idLow)) {
        if (mutateStatus) b.status = "SKIPPED";
        continue;
      }
      if (
        allowTestsPassed &&
        !rawSt &&
        b.tests_passed === true &&
        Array.isArray(b.expected_files) &&
        b.expected_files.length > 0
      ) {
        const credited = SprintPlanLedgerSync.collectCreditedBatchFiles(ctrl, b);
        if (SprintPlanReducer.evaluateBatchFiles(b, credited).complete) {
          if (mutateStatus) b.status = "DONE";
          continue;
        }
      }
      return { index: idx, batch: b, status: rawSt || "PENDING" };
    }
    return null;
  }

  /** Enforce that every non-synthetic batch carries DONE or SKIPPED before Stage-4 fires. */
  static verifyAllBatchesDoneForStage4(ctrl) {
    const realBatches = (Array.isArray(ctrl?.state?.plan?.batches) ? ctrl.state.plan.batches : []).filter(
      (b) => b && !(b.synthetic || b.id === "0")
    );
    const preReconciledAll =
      Boolean(ctrl?.state?.inFinalAllGate) &&
      !ctrl?.state?.inTestRepair &&
      !ctrl?.state?.inQuarantineRepair &&
      (ctrl?.state?.completedBatchIds || []).length === 0 &&
      (ctrl?.state?.skippedBatchIds || []).length === 0 &&
      realBatches.length > 0 &&
      realBatches.every((b) => !String(b.status || "").trim());
    if (preReconciledAll) {
      for (const b of realBatches) b.status = "DONE";
    }
    const incomplete = SprintPlanLedgerSync.findFirstIncompleteBatch(ctrl, {
      mutateStatus: true,
      allowTestsPassed: true,
    });
    if (!incomplete) {
      if (ctrl) ctrl._lastStage4RedirectBatchId = null;
      return { ok: true, incomplete: null, nextStep: null };
    }
    const batchId = String(incomplete.batch.id || "");
    const curIdx = Number(ctrl?.state?.plan?.currentBatchIndex);
    const repeatedBounce = Boolean(
      ctrl && ctrl._lastStage4RedirectBatchId === batchId && curIdx === incomplete.index
    );
    if (ctrl?.state) {
      ctrl.state.inFinalAllGate = false;
      if (ctrl.state.plan) ctrl.state.plan.currentBatchIndex = incomplete.index;
      if (repeatedBounce) {
        ctrl._setStatus?.(
          ctrl.constructor?.STATUS?.PAUSED || "PAUSED",
          `Stage-4 blocked: Batch ${batchId} remains ${incomplete.status} after redirect — review and click Resume.`
        );
      }
      ctrl._persistState?.();
      ctrl._emitStateChange?.();
    }
    if (ctrl) ctrl._lastStage4RedirectBatchId = repeatedBounce ? null : batchId;
    ctrl?.onNotify?.(
      repeatedBounce
        ? `Stage-4 paused: Batch ${batchId} remains ${incomplete.status} (expected DONE).`
        : `Stage-4 blocked: Batch ${batchId} status is ${incomplete.status} (expected DONE) — routing back to Batch ${batchId}.`,
      true
    );
    return { ok: false, incomplete, nextStep: repeatedBounce ? null : { type: "SEND_BATCH_STEP" } };
  }

  /** Return true when a batch step requires hydration (including corpus per-batch inputs). */
  static needsBatchHydration(plan = null, batch = null, hasDataOnlyBypass = false) {
    if (!hasDataOnlyBypass) return true;
    const b = batch || (Array.isArray(plan?.batches) ? plan.batches[Number(plan.currentBatchIndex) || 0] : null);
    return Boolean(b && ((Array.isArray(b.input_files) && b.input_files.length > 0) || (Array.isArray(b.context_files) && b.context_files.length > 0)));
  }

  /** Promote a natively submitted held/staged sprint prompt into WAIT_STREAM monitoring. */
  static prepareNativeSubmitPromotion(ctrl, promptText = "") {
    if (!ctrl || !ctrl.hasPlanOrSeed?.() || !ctrl.isStagedSprintPrompt?.(promptText)) {
      return { promoted: false, step: null };
    }
    const st = ctrl.state, stagedTok = st.stagedBySprintInComposer, pending = st.pendingOutbound;
    st.stagedBySprintInComposer = null;
    st.lastStagedPromptHeader = null;
    const statuses = ctrl.constructor?.STATUS || {};
    if (st.status === (statuses.AWAITING_MANUAL_ACTIONS || "AWAITING_MANUAL_ACTIONS")) {
      ctrl._persistState?.();
      return { promoted: true, step: null };
    }
    const inDiscovery = Boolean(ctrl.hasSeed?.() && !ctrl.hasPlan?.());
    if (
      st.status === (statuses.PAUSED_PROBE_GATE || "PAUSED_PROBE_GATE") ||
      /^###\s+`?\[(?:PROBE|READ)\]`?\s+(?:Execution|Workspace File)\s+Results\b/m.test(String(promptText || ""))
    ) {
      if (inDiscovery) st.discoveryTurnCount = (Number(st.discoveryTurnCount) || 0) + 1;
      else st.probeSubturnCount = (Number(st.probeSubturnCount) || 0) + 1;
    }
    if (ctrl.constructor?.isHaltedStatus?.(st.status)) {
      Object.assign(st, { testRepairAttempts: 0, inTestRepair: false, syntaxRepairAttempts: 0, inQuarantineRepair: false });
    }
    const liveBase = ctrl._snapshotSyncDomBaseline?.() || { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: Date.now() };
    const storedBase = pending?.baseline || stagedTok?.baseline || null;
    const baseline = storedBase && (Number(storedBase.modelCount) || 0) >= (Number(liveBase.modelCount) || 0) ? storedBase : liveBase;
    const parsedGear = String(ctrl._parsePromptGear?.(promptText) || "").trim().toUpperCase();
    const effGear = parsedGear && parsedGear !== "NONE" ? parsedGear : (pending?.gear || stagedTok?.gear || "HIGH");
    const outboundCtx = {
      gear: effGear,
      ...(pending?.model ? { model: pending.model } : {}),
      ...(pending?.tier ? { tier: pending.tier } : {}),
      ...(pending?.allowFamilySwitch ? { allowFamilySwitch: true } : {}),
      prompt: String(promptText || pending?.prompt || ""),
      fileSpecs: Array.isArray(pending?.fileSpecs) ? pending.fileSpecs : [],
      outboundKind: pending?.outboundKind || stagedTok?.outboundKind || "native_submit",
      baseline,
    };
    Object.assign(st, { pendingOutbound: null, pendingBlockId: null, stageError: null, lastError: null, lastOutbound: outboundCtx });
    ctrl._pauseRequested = false;
    ctrl._pauseReason = null;
    ctrl._awaitingInitialStageCommit = false;
    if (ctrl._loopRunning && !ctrl.isRunning?.()) ctrl._cancelActiveLoop?.();
    ctrl._explicitKeepAwakeNext = true;
    ctrl._keepAwakeActive = false;
    const curBatchId = (ctrl.getCurrentBatch?.() && ctrl.getCurrentBatch().id) || "turn";
    ctrl._setStatus?.(
      inDiscovery ? (statuses.DISCOVERING || "DISCOVERING") : (statuses.STREAMING || "STREAMING"),
      inDiscovery
        ? `Discovering '${st.seedManifest.title}' (${st.discoveryTurnCount}/${st.maxDiscoveryTurns})…`
        : `Streaming [${effGear}] Batch ${curBatchId}…`
    );
    return { promoted: true, step: { type: "WAIT_STREAM", baseline, outboundCtx } };
  }

  /** Return true when every non-synthetic plan batch carries status DONE. */
  static areAllPlanBatchesDone(ctrl, ignoreFinalFlag = false) {
    const plan = ctrl?.state?.plan;
    const batches = Array.isArray(plan?.batches) ? plan.batches : [];
    if (!plan || typeof plan !== "object" || !plan.sprint_id) return false;
    const inFinal = !ignoreFinalFlag && Boolean(ctrl?.state?.inFinalAllGate);
    const done = new Set(
      (ctrl?.state?.completedBatchIds || []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean)
    );
    if (batches.length === 0) return done.size > 0 || inFinal;
    if (ctrl?.state?.inTestRepair || ctrl?.state?.inQuarantineRepair) return false;
    const real = batches.filter((b) => b && !(b.synthetic || b.id === "0"));
    if (real.length === 0) return done.size > 0 || inFinal;
    return SprintPlanLedgerSync.findFirstIncompleteBatch(ctrl) === null;
  }

  static _promoteEmptyPlanToSeed(ctrl, plan) {
    const maxDisc = Math.max(1, Number(ctrl.state.maxDiscoveryTurns ?? plan.max_discovery_turns) || 1);
    const seedManifest = {
      sprint_id: plan.sprint_id,
      title: plan.title || plan.sprint_id,
      target_projects: [...(plan.target_projects || [])],
      gear: SprintPlanReducer.normalizeGear(plan.gear, "HIGH") || "HIGH",
      autonomy_mode: ctrl.state.autonomyMode || plan.autonomy_mode || "yolo",
      max_discovery_turns: maxDisc,
      context_files: [...(plan.context_files || [])],
      manual_actions: ctrl.getManualActions?.() || plan.manual_actions || [],
      objective: String(plan.objective || plan.prompt || plan.title || plan.sprint_id),
    };
    Object.assign(ctrl.state, { seedManifest, plan: null, inFinalAllGate: false });
    ctrl._setStatus?.(ctrl.constructor?.STATUS?.DISCOVERING || "DISCOVERING", `Routing '${seedManifest.title}' to Stage-0 discovery…`);
    ctrl._persistState?.();
  }

  /** Route null-batch states to Stage-0 discovery or Stage-4 completion. */
  static resolveNullBatchFallback(ctrl, opts = {}, hooks = {}) {
    const allDone = SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl);
    const plan = ctrl?.state?.plan;
    const isDisc = Boolean(ctrl?.hasSeed?.() || (plan?.sprint_id && (!Array.isArray(plan.batches) || plan.batches.length === 0) && !allDone));
    if (!isDisc && !allDone) {
      if (opts?.mode === "spec") throw new Error("No active sprint batch available.");
      return Promise.reject(new Error("No active sprint batch available."));
    }
    if (isDisc) {
      if (!ctrl.hasSeed?.() && plan?.sprint_id && ctrl.state) SprintPlanLedgerSync._promoteEmptyPlanToSeed(ctrl, plan);
      const spec = ctrl?._buildSeedPlannerOutboundSpec?.() || {
        gear: "HIGH",
        prompt: String(ctrl?.state?.seedManifest?.objective || ""),
        fileSpecs: [],
        outboundKind: "seed_turn0",
      };
      return opts?.mode === "spec" ? spec : Promise.resolve({ action: "discovery", step: { type: "SEND_SEED_PLAN" }, outboundSpec: spec });
    }
    if (opts?.mode === "spec") {
      if (ctrl?.state) ctrl.state.inFinalAllGate = true;
      return ctrl?.state?.lastOutbound?.prompt
        ? { ...ctrl.state.lastOutbound }
        : {
            gear: SprintPlanReducer.normalizeGear(plan?.gear, "MED") || "MED",
            prompt: `[MED]\nAll batches in '${plan?.title || plan?.sprint_id || "sprint"}' are DONE.`,
            fileSpecs: [],
            outboundKind: "stage4_fallback",
          };
    }
    return (async () => {
      const effCtrl = ctrl?.hasPlan?.() ? ctrl : Object.create(ctrl, { hasPlan: { value: () => true } });
      if (ctrl?.state) ctrl.state.inFinalAllGate = false;
      const prov = typeof hooks?.resolveProvenance === "function" ? hooks.resolveProvenance(ctrl) : {};
      const rescued = await SprintSettlementRechecker.tryAutoIngestSettledBlocksBeforePause(effCtrl, { provenance: prov });
      if (rescued?.halted) return { action: "halted", ingested: Boolean(rescued.ingested), halted: true, step: null };
      if (!SprintPlanLedgerSync.areAllPlanBatchesDone(ctrl, true) && ctrl?.getCurrentBatch?.()) {
        return { action: "batch_resumed", ingested: Boolean(rescued?.ingested), step: { type: "SEND_BATCH_STEP" } };
      }
      if (ctrl?.state) ctrl.state.inFinalAllGate = true;
      ctrl?._persistState?.();
      const step =
        opts?.runStage4 === false
          ? { type: "RUN_FINAL_ALL_GATE" }
          : ctrl?._runStage4FinalAllGate
          ? await ctrl._runStage4FinalAllGate(ctrl)
          : await hooks.runStage4?.(ctrl);
      return { action: "stage4", ingested: Boolean(rescued?.ingested), appliedCount: Number(rescued?.appliedCount) || 0, step: step || null };
    })();
  }
}
