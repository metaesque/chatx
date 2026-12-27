import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { SprintQueueDrainHelper } from "../../../../lib/javascript/mxy/chatx/SprintQueueDrainHelper.js";

test("test_resolveFiveHourPct_and_75CapGuard", async () => {
  const hud = {
    bridgeOnline: true,
    quotaPill: { lastSnapshot: { fiveHourPct: 75.5 } },
    bridge: {
      lastStatusData: { sprint_queue: { queued_count: 1, can_admit_any: true } },
      sprintLedger: async () => {
        throw new Error("Must not call bridge when >= 75%");
      },
    },
  };
  assert.equal(SprintQueueDrainHelper.resolveFiveHourPct(hud, {}), 75.5);
  const capped = await SprintQueueDrainHelper.maybeDrainSprintQueue({ hud });
  assert.equal(capped.admitted, false);
  assert.equal(capped.reason, "current_5h_cap_reached");
});

test("test_maybeDrainSprintQueue_handoffFallback", async () => {
  const handoffs = [];
  const notices = [];
  const coord = {
    _queueDrainInFlight: false,
    hud: {
      bridgeOnline: true,
      showNotice: (m, err) => notices.push({ m, err }),
      runtimeMessenger: async (msg) => {
        handoffs.push(msg);
        return { ok: true };
      },
      sprintController: {
        pathScopeGetter: () => "/u/0/app/c1",
      },
      bridge: {
        lastStatusData: {
          quota_status: { primary: { fiveHourPct: 62.0 } },
          sprint_queue: { queued_count: 1, can_admit_any: true },
        },
        sprintLedger: async (body) => ({
          ok: true,
          data: {
            ok: true,
            admitted: true,
            projected_5h_pct: 70.0,
            queued_count: 0,
            item: {
              sprint_id: "QS-HANDOFF",
              kind: "seed",
              payload: { sprint_id: "QS-HANDOFF", gear: "HIGH", target_projects: ["qs"] },
            },
          },
          req: body,
        }),
      },
    },
  };
  const res = await SprintQueueDrainHelper.maybeDrainSprintQueue(coord);
  assert.equal(res.admitted, true);
  assert.equal(res.launched, true);
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].sprintId, "QS-HANDOFF");
  assert.equal(notices.length, 1);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintQueueDrainHelper.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "SprintQueueDrainHelper.js"),
    []
  );
});
