import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { QuotaHudPillController } from "../../../../lib/javascript/mxy/chatx/QuotaHudPillController.js";
import { makeDomNode } from "./GemxHudViewTestHarness.js";

const FIXED_NOW = Date.parse("2026-12-07T14:00:00Z");

test("test_classifyTone_thresholds", () => {
  assert.equal(QuotaHudPillController.classifyTone(null), "unsampled");
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: null, weeklyPct: null }),
    "unsampled"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 42, weeklyPct: 12 }),
    "green"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 74.9, weeklyPct: 50 }),
    "green"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 75, weeklyPct: 18 }),
    "amber"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 40, weeklyPct: 89.4 }),
    "amber"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 90, weeklyPct: 22 }),
    "red"
  );
  assert.equal(
    QuotaHudPillController.classifyTone({ fiveHourPct: 55, weeklyPct: 95 }),
    "red"
  );
});

test("test_formatBadgeText_and_countdown", () => {
  assert.equal(QuotaHudPillController.formatBadgeText(null), "-- / --");
  assert.equal(
    QuotaHudPillController.formatBadgeText({ fiveHourPct: 42, weeklyPct: 12 }),
    "42% / 12%"
  );
  assert.equal(
    QuotaHudPillController.formatBadgeText({ fiveHourPct: 87.6, weeklyPct: null }),
    "88% / --"
  );

  assert.equal(
    QuotaHudPillController.formatCountdown(FIXED_NOW + 90 * 60 * 1000, FIXED_NOW),
    "resets in 1h 30m"
  );
  assert.equal(
    QuotaHudPillController.formatCountdown(
      FIXED_NOW + (3 * 86400 + 4 * 3600) * 1000,
      FIXED_NOW
    ),
    "resets in 3d 4h"
  );
  assert.equal(
    QuotaHudPillController.formatCountdown(FIXED_NOW - 15000, FIXED_NOW),
    "rolling over (46s settle)"
  );
  assert.equal(
    QuotaHudPillController.formatCountdown(FIXED_NOW - 90000, FIXED_NOW),
    "reset due"
  );
});

test("test_formatTooltip_exactPctAndReset", () => {
  const unsampledTip = QuotaHudPillController.formatTooltip(null, FIXED_NOW);
  assert.match(unsampledTip, /awaiting first \/usage sample/);

  const tip = QuotaHudPillController.formatTooltip(
    {
      accountSlot: 2,
      fiveHourPct: 91.5,
      fiveHourResetAt: FIXED_NOW + 45 * 60 * 1000,
      weeklyPct: 34,
      weeklyResetAt: FIXED_NOW + 2 * 86400 * 1000,
    },
    FIXED_NOW
  );
  assert.match(tip, /Gemini Quota \(\/u\/2\)/);
  assert.match(tip, /5-hour window: 91\.5% \(resets in 45m\)/);
  assert.match(tip, /Weekly window: 34% \(resets in 2d\)/);
});

test("test_resolveSnapshotForScope_slots", () => {
  const quotaStatus = {
    account_slot: 0,
    primary: { accountSlot: 0, fiveHourPct: 20, weeklyPct: 8 },
    accounts: {
      "0": { accountSlot: 0, fiveHourPct: 20, weeklyPct: 8 },
      "2": { accountSlot: 2, fiveHourPct: 88, weeklyPct: 41 },
    },
  };
  assert.equal(
    QuotaHudPillController.resolveSnapshotForScope(quotaStatus, "/u/2/app/c1")?.fiveHourPct,
    88
  );
  assert.equal(
    QuotaHudPillController.resolveSnapshotForScope(quotaStatus, "/u/0/app/c2")?.fiveHourPct,
    20
  );
  assert.equal(
    QuotaHudPillController.resolveSnapshotForScope(quotaStatus, "/app/c3")?.fiveHourPct,
    20
  );
  assert.equal(
    QuotaHudPillController.resolveSnapshotForScope(quotaStatus, "/u/4/app/c4"),
    null
  );
});

test("test_mount_and_syncFromBridgeStatus", () => {
  const doc = { createElement: (t) => makeDomNode(t) };
  const shadow = makeDomNode("shadow-root");
  const rail = makeDomNode("div");
  const band = makeDomNode("span");
  band.id = "gxBand";
  const turnLbl = makeDomNode("span");
  turnLbl.id = "gxTurnLbl";
  rail.appendChild(band);
  rail.appendChild(turnLbl);

  let currentPath = "/u/1/app/chat_pill";
  const ctrl = new QuotaHudPillController({
    doc,
    win: { location: { get pathname() { return currentPath; } } },
    nowFn: () => FIXED_NOW,
  });
  const pill = ctrl.mount(rail, { shadowRoot: shadow, beforeEl: turnLbl });
  assert.ok(pill);
  assert.equal(rail.children[1].id, "gxQuotaPill");
  assert.equal(pill.textContent, "-- / --");
  assert.equal(pill.getAttribute("data-quota-tone"), "unsampled");
  assert.match(QuotaHudPillController.getStyles(), /\.gemx-rail\.collapsed #gxQuotaPill/);

  ctrl.syncFromBridgeStatus({
    quota_status: {
      accounts: {
        "1": {
          accountSlot: 1,
          fiveHourPct: 42,
          fiveHourResetAt: FIXED_NOW + 3600000,
          weeklyPct: 12,
          weeklyResetAt: FIXED_NOW + 86400000,
          sampledAt: FIXED_NOW,
        },
      },
    },
  });
  assert.equal(pill.textContent, "42% / 12%");
  assert.equal(pill.getAttribute("data-quota-tone"), "green");

  currentPath = "/u/3/app/other_account";
  ctrl.syncFromBridgeStatus({
    quota_status: {
      accounts: {
        "1": { accountSlot: 1, fiveHourPct: 42, weeklyPct: 12, sampledAt: FIXED_NOW },
      },
    },
  });
  assert.equal(pill.textContent, "-- / --");
  assert.equal(pill.getAttribute("data-quota-tone"), "unsampled");
});

test("test_refreshNow_clickAndInitialLoad", async () => {
  const doc = { createElement: (t) => makeDomNode(t) };
  const rail = makeDomNode("div");
  const messages = [];

  const ctrl = new QuotaHudPillController({
    doc,
    win: { location: { pathname: "/u/0/app/c9", href: "https://gemini.google.com/u/0/app/c9" } },
    nowFn: () => FIXED_NOW,
    runtimeMessenger: async (msg) => {
      messages.push(msg);
      if (msg.type === GemxConfig.MSG.GET_QUOTA_STATUS) {
        return {
          ok: true,
          snapshot: {
            accountSlot: 0,
            fiveHourPct: 77,
            fiveHourResetAt: FIXED_NOW + 1800000,
            weeklyPct: 25,
            weeklyResetAt: FIXED_NOW + 172800000,
            sampledAt: FIXED_NOW - 1000,
          },
        };
      }
      return {
        ok: true,
        snapshot: {
          accountSlot: 0,
          fiveHourPct: 93,
          fiveHourResetAt: FIXED_NOW + 1200000,
          weeklyPct: 26,
          weeklyResetAt: FIXED_NOW + 172800000,
          sampledAt: FIXED_NOW,
        },
      };
    },
  });

  const pill = ctrl.mount(rail);
  await ctrl.loadInitialSnapshot();
  assert.equal(pill.textContent, "77% / 25%");
  assert.equal(pill.getAttribute("data-quota-tone"), "amber");
  assert.equal(messages[0].type, GemxConfig.MSG.GET_QUOTA_STATUS);
  assert.equal(messages[0].refreshIfEmpty, true);

  pill.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(messages[1].type, GemxConfig.MSG.REFRESH_QUOTA_STATUS);
  assert.equal(pill.textContent, "93% / 26%");
  assert.equal(pill.getAttribute("data-quota-tone"), "red");
});

test("test_refreshNow_diagnostics", async () => {
  const doc = { createElement: (t) => makeDomNode(t) };
  const rail = makeDomNode("div");
  const notices = [];
  const sentMsgs = [];
  let mode = "empty";

  const ctrl = new QuotaHudPillController({
    doc,
    win: { location: { pathname: "/u/2/app/c1", href: "https://gemini.google.com/u/2/app/c1" } },
    nowFn: () => FIXED_NOW,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
    runtimeMessenger: async (msg) => {
      sentMsgs.push(msg);
      if (msg.type === GemxConfig.MSG.GET_QUOTA_STATUS) {
        return { ok: true, snapshot: null, quota_status: { last_error: "dom_fallback_empty", accounts: {} } };
      }
      if (mode === "empty") return { ok: false, parseEmpty: true, error: "usage_percentages_unavailable" };
      if (mode === "auth") return { ok: false, authOrParseBlocked: true };
      return {
        ok: true,
        snapshot: {
          accountSlot: 2,
          fiveHourPct: 38,
          fiveHourResetAt: FIXED_NOW + 3600000,
          weeklyPct: 16,
          weeklyResetAt: FIXED_NOW + 86400000,
          sampledAt: FIXED_NOW,
        },
      };
    },
  });

  const pill = ctrl.mount(rail);
  await ctrl.loadInitialSnapshot();
  assert.equal(sentMsgs[0].wait, true);
  assert.equal(pill.textContent, "-- / --");
  assert.equal(pill.getAttribute("data-quota-diagnostic"), "dom_fallback_empty");
  assert.match(pill.title, /dom_fallback_empty/);

  await ctrl.refreshNow();
  assert.equal(pill.getAttribute("aria-busy"), "false");
  assert.equal(pill.getAttribute("data-quota-diagnostic"), "usage_percentages_unavailable");
  assert.equal(notices.length, 1);

  mode = "auth";
  await ctrl.refreshNow();
  assert.match(pill.getAttribute("data-quota-diagnostic"), /sign-in required/);

  mode = "live";
  await ctrl.refreshNow();
  assert.equal(pill.textContent, "38% / 16%");
  assert.equal(pill.getAttribute("data-quota-tone"), "green");
  assert.equal(pill.getAttribute("data-quota-diagnostic") || "", "");
  assert.equal(pill.title.includes("sign-in required"), false);
});
