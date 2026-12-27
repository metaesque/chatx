import test from "node:test";
import assert from "node:assert/strict";
import { TabTelemetryReporter } from "../../../../lib/javascript/mxy/chatx/TabTelemetryReporter.js";

test("test_sampleJsHeap", () => {
  const mib = 1024 * 1024;
  const sample = TabTelemetryReporter.sampleJsHeap({
    memory: {
      usedJSHeapSize: 120 * mib,
      totalJSHeapSize: 160 * mib,
      jsHeapSizeLimit: 4096 * mib,
    },
  });
  assert.equal(sample.usedMb, 120);
  assert.equal(sample.totalMb, 160);
  assert.equal(sample.limitMb, 4096);
  assert.equal(TabTelemetryReporter.sampleJsHeap({}), null);
  assert.equal(TabTelemetryReporter.sampleJsHeap(null), null);
});

test("test_collectSnapshot", () => {
  const fakeHud = {
    doc: { title: "  todo:  Sprint   CHELAX-TABS  " },
    win: {
      location: {
        href: "https://gemini.google.com/u/0/app/chat42",
        pathname: "/u/0/app/chat42",
      },
      performance: {
        memory: { usedJSHeapSize: 104857600, jsHeapSizeLimit: 4294967296 },
      },
    },
    sprintController: {
      state: { sprintId: "CHELAX-TABS", status: "RUNNING" },
      getCurrentBatch: () => ({ id: "B5-gemx-telemetry" }),
    },
    lastLedger: { turnCount: 9, retainedTokens: 54000 },
    lastPageState: "IDLE",
  };
  const snap = TabTelemetryReporter.collectSnapshot(fakeHud);
  assert.equal(snap.title, "todo: Sprint CHELAX-TABS");
  assert.equal(snap.chatScope, "/u/0/app/chat42");
  assert.equal(snap.sprintId, "CHELAX-TABS");
  assert.equal(snap.sprintStatus, "RUNNING");
  assert.equal(snap.batchId, "B5-gemx-telemetry");
  assert.equal(snap.turnCount, 9);
  assert.equal(snap.kvTokens, 54000);
  assert.equal(snap.jsHeap.usedMb, 100);
});

test("test_buildStatusQueryExtras", () => {
  const extras = TabTelemetryReporter.buildStatusQueryExtras(null, {
    snapshot: {
      title: "My Chat",
      sprintId: "CHELAX-TABS",
      sprintStatus: "STREAMING",
      batchId: "B5",
      pageState: "STREAMING",
      turnCount: 4,
      kvTokens: 12000,
      jsHeap: { usedBytes: 52428800, usedMb: 50, limitBytes: 4294967296, limitMb: 4096 },
    },
  });
  assert.equal(extras.title, "My Chat");
  assert.equal(extras.sprint_id, "CHELAX-TABS");
  assert.equal(extras.batch_id, "B5");
  assert.equal(extras.turn_count, "4");
  assert.equal(extras.heap_mb, "50");
  assert.equal(extras.heap_limit_mb, "4096");
});

test("test_emitHeartbeat", () => {
  const sent = [];
  const res = TabTelemetryReporter.emitHeartbeat(null, {
    runtimeMessenger: async (msg) => {
      sent.push(msg);
      return { ok: true };
    },
    snapshot: {
      title: "Heartbeat Tab",
      url: "https://gemini.google.com/app/hb1",
      chatScope: "/app/hb1",
      sprintId: "CHELAX-TABS",
      sprintStatus: "RUNNING",
      batchId: "B5",
      pageState: "IDLE",
      turnCount: 3,
      kvTokens: 9000,
      jsHeap: { usedBytes: 62914560, totalBytes: 83886080, limitBytes: 4294967296, usedMb: 60, limitMb: 4096 },
    },
  });
  assert.equal(res.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, TabTelemetryReporter.HEARTBEAT_MSG_TYPE);
  assert.equal(sent[0].telemetry.sprint_id, "CHELAX-TABS");
  assert.equal(sent[0].telemetry.js_heap.usedJSHeapSize, 62914560);
});

test("test_applyDotTooltip", () => {
  const dot = { title: "" };
  const text = TabTelemetryReporter.applyDotTooltip(dot, {
    baseTitle: "hodo bridge v1.13.53 online (127.0.0.1:8766)",
    statusData: {
      tab_telemetry: {
        tab_count: 3,
        stale_tab_count: 1,
        tab: {
          title: "todo: Sprint CHELAX-TABS",
          sprint_id: "CHELAX-TABS",
          sprint_status: "RUNNING",
          batch_id: "B5",
          js_heap_used_mb: 142.5,
          js_heap_limit_mb: 4096,
          windows: {
            "1m": {
              commands: { count: 2, avg_wall_ms: 85.4, avg_cpu_ms: 11.2 },
              polls: { count: 14, avg_wall_ms: 1.4, avg_cpu_ms: 0.2 },
            },
            "10m": {
              commands: { count: 7, avg_wall_ms: 110.0, avg_cpu_ms: 15.0 },
              polls: { count: 90, avg_wall_ms: 1.5, avg_cpu_ms: 0.2 },
            },
            "60m": {
              commands: { count: 18, avg_wall_ms: 95.0, avg_cpu_ms: 14.0 },
              polls: { count: 320, avg_wall_ms: 1.5, avg_cpu_ms: 0.2 },
            },
          },
        },
      },
    },
  });
  assert.equal(dot.title, text);
  assert.equal(text.includes("hodo bridge v1.13.53 online"), true);
  assert.equal(text.includes("Tab: todo: Sprint CHELAX-TABS"), true);
  assert.equal(text.includes("Sprint: CHELAX-TABS | RUNNING | B5"), true);
  assert.equal(text.includes("JS Heap: 142.5 MB / 4096 MB"), true);
  assert.equal(text.includes("Live Tabs: 3, 1 stale"), true);
  assert.equal(text.includes("1m: cmd=2 (85.4ms wall, 11.2ms cpu) | poll=14 (1.4ms)"), true);
  assert.equal(text.includes("10m: cmd=7"), true);
  assert.equal(text.includes("60m: cmd=18"), true);
});
