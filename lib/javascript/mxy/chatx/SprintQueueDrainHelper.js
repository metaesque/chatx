/** Evaluates 80%-cap drain-to-completion sprint queue admission for GemX. */

import { GemxConfig } from "./GemxConfig.js";

/** Coordinates non-reentrant queue_admit checks and seed/manifest launches. */
export class SprintQueueDrainHelper {
  /** Resolve live 5-hour quota percentage across context, pill, and bridge. */
  static resolveFiveHourPct(hud, ctx = {}, stData = null, qSnap = null) {
    const rawPct =
      ctx?.current5hPct ??
      ctx?.fiveHourPct ??
      hud?.quotaPill?.lastSnapshot?.fiveHourPct ??
      stData?.quota_status?.primary?.fiveHourPct ??
      qSnap?.current_5h_pct ??
      null;
    return rawPct !== null && rawPct !== undefined && Number.isFinite(Number(rawPct))
      ? Number(rawPct)
      : null;
  }

  /** Request queue_admit when 5h quota < 75% and launch admitted sprint work. */
  static async maybeDrainSprintQueue(coord, ctx = {}) {
    const hud = coord?.hud;
    const ctrl = hud?.sprintController;
    const br = hud?.bridge;
    if (
      !coord ||
      coord._queueDrainInFlight ||
      !br ||
      typeof br.sprintLedger !== "function" ||
      hud?.bridgeOnline === false
    ) {
      return { ok: true, admitted: false, skipped: true };
    }
    const stData = ctx?.statusData || br.lastStatusData || null;
    if (stData?.pending_sprint_launch?.launch_id) {
      return { ok: true, admitted: false, reason: "pending_launch_exists" };
    }
    const qSnap = ctx?.sprintQueue || stData?.sprint_queue || null;
    if (qSnap && Number(qSnap.queued_count) <= 0) {
      return { ok: true, admitted: false, reason: "queue_empty" };
    }
    const fhPct = SprintQueueDrainHelper.resolveFiveHourPct(hud, ctx, stData, qSnap);
    if (qSnap === null && fhPct === null && !ctx?.forceQueueCheck) {
      return { ok: true, admitted: false, reason: "quota_unsampled" };
    }
    if (fhPct !== null && fhPct >= 75) {
      return { ok: true, admitted: false, reason: "current_5h_cap_reached" };
    }
    if (
      qSnap &&
      qSnap.can_admit_any === false &&
      ctx?.reason !== "completed" &&
      !ctx?.forceQueueCheck
    ) {
      return { ok: true, admitted: false, reason: "projected_or_lock_blocked" };
    }
    coord._queueDrainInFlight = true;
    try {
      const hasClaimFn = typeof ctrl?.maybeClaimPendingLaunch === "function";
      const scope = String(ctrl?.pathScopeGetter?.() || "");
      const res = await br.sprintLedger({
        op: "queue_admit",
        ...(fhPct !== null ? { current_5h_pct: fhPct } : {}),
        ...(scope ? { chat_scope: scope } : {}),
        stage_pending_launch: hasClaimFn,
      });
      const d = res?.data && typeof res.data === "object" ? res.data : res;
      if (!res?.ok || !d?.admitted || !d?.item) return d || { ok: false, admitted: false };
      if (qSnap && Number.isFinite(Number(d.queued_count))) {
        qSnap.queued_count = Number(d.queued_count);
      }
      const item = d.item;
      const isMan = item.kind === "manifest";
      let launched = false;
      if (hasClaimFn && d.pending_launch?.launch_id) {
        const cRes = await ctrl.maybeClaimPendingLaunch({
          pending_sprint_launch: d.pending_launch,
        });
        launched = Boolean(cRes?.claimed || cRes?.ok);
      } else {
        const messenger = hud?.runtimeMessenger || ctrl?.runtimeMessenger;
        if (typeof messenger === "function") {
          const hRes = await messenger({
            type: GemxConfig.MSG?.SPRINT_HANDOFF || "GEMX_SPRINT_HANDOFF",
            kind: item.kind || "seed",
            sprintId: item.sprint_id,
            gear: item.payload?.gear || "HIGH",
            shouldSend: true,
            seedSprintState: isMan ? { plan: item.payload } : { seedManifest: item.payload },
          });
          launched = Boolean(hRes?.ok !== false);
        }
      }
      if (launched) {
        hud?.showNotice?.(
          `🚀 Admitted queued sprint ${item.sprint_id} (projected 5h ${d.projected_5h_pct}% <= 80%).`,
          false
        );
      }
      return { ...d, launched };
    } catch (_) {
      return { ok: false, admitted: false };
    } finally {
      coord._queueDrainInFlight = false;
    }
  }
}
