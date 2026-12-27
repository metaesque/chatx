import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { GemxRouteGate } from "../../../../lib/javascript/mxy/chatx/GemxRouteGate.js";

function buildMockUsageHtml({ fhPct = 37, fhMin = 120, wkPct = 18, wkDays = 4 } = {}) {
  return [
    "\x3csection\x3e\x3ch2\x3e5-hour usage\x3c/h2\x3e",
    `\x3cdiv role="progressbar" aria-valuenow="${fhPct}"\x3e\x3c/div\x3e`,
    `\x3cp\x3e${fhPct}% used · Resets in ${fhMin} min\x3c/p\x3e\x3c/section\x3e`,
    "\x3csection\x3e\x3ch2\x3eWeekly usage\x3c/h2\x3e",
    `\x3cdiv role="progressbar" aria-valuenow="${wkPct}"\x3e\x3c/div\x3e`,
    `\x3cp\x3e${wkPct}% used · Resets in ${wkDays} days\x3c/p\x3e\x3c/section\x3e`,
  ].join("\n");
}

test("test_extractPathname", () => {
  assert.equal(GemxRouteGate.extractPathname("https://gemini.google.com/u/2/usage?hl=en#top"), "/u/2/usage");
  assert.equal(GemxRouteGate.extractPathname("/u/0/app/chat123?x=1"), "/u/0/app/chat123");
  assert.equal(GemxRouteGate.extractPathname("app"), "/app");
  assert.equal(GemxRouteGate.extractPathname(""), "");
});

test("test_isChatRoute", () => {
  assert.equal(GemxRouteGate.isChatRoute("/app"), true);
  assert.equal(GemxRouteGate.isChatRoute("/app/deadbeef"), true);
  assert.equal(GemxRouteGate.isChatRoute("/u/0/app"), true);
  assert.equal(GemxRouteGate.isChatRoute("/u/3/app/abc123"), true);
  assert.equal(GemxRouteGate.isChatRoute("https://gemini.google.com/u/1/app/c1"), true);
  assert.equal(GemxRouteGate.isChatRoute("/usage"), false);
  assert.equal(GemxRouteGate.isChatRoute("/u/0/usage"), false);
  assert.equal(GemxRouteGate.isChatRoute("https://gemini.google.com/u/2/usage"), false);
  assert.equal(GemxRouteGate.isChatRoute("/gems"), false);
  assert.equal(GemxRouteGate.isChatRoute("/app-settings"), false);
  assert.equal(GemxRouteGate.isChatRoute(""), false);
});

test("test_isUsageRoute", () => {
  assert.equal(GemxRouteGate.isUsageRoute("/usage"), true);
  assert.equal(GemxRouteGate.isUsageRoute("/u/0/usage"), true);
  assert.equal(GemxRouteGate.isUsageRoute("https://gemini.google.com/u/4/usage?tab=1"), true);
  assert.equal(GemxRouteGate.isUsageRoute("/u/0/app"), false);
  assert.equal(GemxRouteGate.isUsageRoute("/gems"), false);
});

test("test_parseUsageDocument", () => {
  const fixedNow = Date.parse("2026-12-17T20:00:00Z");
  const mockDoc = {
    body: { innerText: "", innerHTML: buildMockUsageHtml({ fhPct: 62, fhMin: 45, wkPct: 24, wkDays: 5 }) },
    documentElement: { outerHTML: "\x3chtml\x3e\x3cbody\x3eLoading shell\x3c/body\x3e\x3c/html\x3e" },
    querySelectorAll: () => [],
  };
  const parsed = GemxRouteGate.parseUsageDocument(mockDoc, {
    url: "https://gemini.google.com/u/1/usage",
    nowMs: fixedNow,
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.accountSlot, 1);
  assert.equal(parsed.fiveHourPct, 62);
  assert.equal(parsed.weeklyPct, 24);
});

test("test_runPassiveUsageSnapshot_reports", async () => {
  const fixedNow = Date.parse("2026-12-17T20:10:00Z");
  const html = buildMockUsageHtml({ fhPct: 41, fhMin: 80, wkPct: 15, wkDays: 3 });
  const mockDoc = {
    body: { innerText: "", innerHTML: html },
    documentElement: { outerHTML: html },
    querySelectorAll: () => [],
  };
  const mockWin = { location: { href: "https://gemini.google.com/u/2/usage", pathname: "/u/2/usage" } };
  const sent = [];

  const res = await GemxRouteGate.runPassiveUsageSnapshot({
    doc: mockDoc,
    win: mockWin,
    nowFn: () => fixedNow,
    sleepFn: async () => {},
    runtimeMessenger: async (msg) => {
      sent.push(msg);
      return { ok: true, passiveIngested: true };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.reported, true);
  assert.equal(res.attempts, 1);
  assert.equal(res.accountSlot, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, GemxConfig.MSG.GET_QUOTA_STATUS);
  assert.equal(sent[0].accountSlot, 2);
  assert.equal(sent[0].passiveSnapshot.fiveHourPct, 41);
  assert.equal(sent[0].passiveSnapshot.weeklyPct, 15);
});

test("test_runPassiveUsageSnapshot_retries", async () => {
  const fixedNow = Date.parse("2026-12-17T20:20:00Z");
  let hydrated = false;
  let sleeps = 0;
  const loadingHtml = "\x3cdiv\x3eLoading...\x3c/div\x3e";
  const readyHtml = buildMockUsageHtml({ fhPct: 73, fhMin: 50, wkPct: 29, wkDays: 2 });
  const mockDoc = {
    get body() {
      const html = hydrated ? readyHtml : loadingHtml;
      return { innerText: "", innerHTML: html };
    },
    get documentElement() {
      const html = hydrated ? readyHtml : loadingHtml;
      return { outerHTML: html };
    },
    querySelectorAll: () => [],
  };
  const res = await GemxRouteGate.runPassiveUsageSnapshot({
    doc: mockDoc,
    win: { location: { href: "https://gemini.google.com/u/0/usage", pathname: "/u/0/usage" } },
    maxAttempts: 3,
    delayMs: 10,
    nowFn: () => fixedNow,
    sleepFn: async () => {
      sleeps += 1;
      hydrated = true;
    },
    runtimeMessenger: async () => ({ ok: true }),
  });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(sleeps, 1);
  assert.equal(res.snapshot.fiveHourPct, 73);
});

test("test_handleNonChatRoute_skips", async () => {
  let msgCalls = 0;
  const res = await GemxRouteGate.handleNonChatRoute({
    routePath: "/gems",
    runtimeMessenger: async () => {
      msgCalls += 1;
      return { ok: true };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.skipped, true);
  assert.equal(res.routeKind, "other");
  assert.equal(msgCalls, 0);
});
