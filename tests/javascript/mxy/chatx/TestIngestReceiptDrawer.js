import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IngestReceiptDrawer } from "../../../../lib/javascript/mxy/chatx/IngestReceiptDrawer.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function makeNode(tag) {
  const listeners = {};
  return {
    tagName: String(tag || "DIV").toUpperCase(),
    textContent: "",
    style: { cssText: "" },
    attrs: {},
    children: [],
    parentNode: null,
    parentElement: null,
    set innerHTML(v) {
      if (v === "") this.children = [];
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    appendChild(c) {
      c.parentNode = this;
      c.parentElement = this;
      this.children.push(c);
      return c;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        this.parentElement = null;
        this.parentNode = null;
      }
    },
    querySelector(sel) {
      const m = sel.match(/\[([^=\]]+)="([^"]+)"\]/);
      if (!m) return null;
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.getAttribute(m[1]) === m[2]) return c;
          const sub = walk(c);
          if (sub) return sub;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(t, fn) {
      (listeners[t] = listeners[t] || []).push(fn);
    },
    click() {
      for (const fn of listeners.click || []) fn({ stopPropagation() {} });
    },
  };
}

test("test_formatReceiptSummary_buckets", () => {
  const reproA = {
    direct_files_written: [],
    quarantine_files_promoted: ["a.py", "b.py", "c.py", "d.py", "e.py", "f.py"],
    source_quarantine_id: "gemx_705989253_t9_abcdef",
    structured_records_applied: { total: 1, counts: { MEM: 1 }, ledger_paths: ["qs/data/memory/memories.jsonl"] },
    noop_identical_files: [],
    total_mutations: 7,
  };
  assert.equal(
    IngestReceiptDrawer.formatReceiptSummary(reproA),
    "Applied 7 changes: 6 promoted from quarantine + 1 MEM"
  );

  const standaloneMem = {
    direct_files_written: [],
    quarantine_files_promoted: [],
    structured_records_applied: { total: 2, counts: { MEM: 1, TODO: 1 }, ledger_paths: [] },
    noop_identical_files: [],
    total_mutations: 2,
  };
  assert.equal(
    IngestReceiptDrawer.formatReceiptSummary(standaloneMem),
    "Applied 2 changes: 1 MEM + 1 TODO"
  );

  const trueNoop = {
    direct_files_written: [],
    quarantine_files_promoted: [],
    structured_records_applied: { total: 0, counts: {}, ledger_paths: [] },
    noop_identical_files: ["same.py"],
    total_mutations: 0,
  };
  assert.equal(IngestReceiptDrawer.formatReceiptSummary(trueNoop), "Applied (0 changes)");
  assert.equal(
    IngestReceiptDrawer.buildSuccessBadge(reproA, "Applied", "RTT 42ms"),
    "✅ Applied 7 changes: 6 promoted from quarantine + 1 MEM · RTT 42ms"
  );
});

test("test_syncFromStatus_and_lifecycle", () => {
  const tracker = new IngestReceiptDrawer();
  const scope = "/app/chat705";

  const rec422 = tracker.recordQuarantineFailure(
    {
      quarantine_id: "gemx_705_t9_abcdef",
      staged_files: ["agent/bin/a.py", "agent/bin/b.py"],
      quarantine: { files_dir: "tasks/data/.quarantine/gemx_705/files" },
    },
    scope,
    { turnNumber: 9 }
  );
  assert.equal(rec422.quarantineId, "gemx_705_t9_abcdef");
  assert.deepEqual(rec422.stagedFiles, ["agent/bin/a.py", "agent/bin/b.py"]);

  const turns = [
    {
      turnNumber: 10,
      promptText:
        "### SELF-HEAL OVERLAY INSTRUCTIONS (merge_quarantine=true, quarantine_id=gemx_705_t9_abcdef)\n" +
        "QUARANTINE_ID: gemx_705_t9_abcdef\n" +
        "### ALREADY-STAGED CLEAN QUARANTINE FILES (DO NOT RE-EMIT):\n" +
        "- agent/bin/a.py\n- agent/bin/b.py\n",
    },
  ];
  const fromPrompt = IngestReceiptDrawer.extractPendingFromTurns(turns, scope);
  assert.equal(fromPrompt.quarantineId, "gemx_705_t9_abcdef");
  assert.deepEqual(fromPrompt.stagedFiles, ["agent/bin/a.py", "agent/bin/b.py"]);

  // Delta-only ingest keeps pending quarantine and records warning
  tracker.recordIngestOutcome(
    {
      promoted_from_quarantine: false,
      pending_quarantine: { quarantine_id: "gemx_705_t9_abcdef", status: "pending", staged_files: ["agent/bin/a.py", "agent/bin/b.py"] },
      pending_quarantine_warning: "2 staged files remain unpromoted",
    },
    scope
  );
  assert.equal(tracker.getPendingQuarantine(scope, turns).warning, "2 staged files remain unpromoted");

  // Promotion clears pending state and tombstones ID so prompt markers do not resurrect it
  tracker.recordIngestOutcome({ promoted_from_quarantine: true, quarantine_id: "gemx_705_t9_abcdef" }, scope);
  assert.equal(tracker.getPendingQuarantine(scope, turns), null);

  // GET /status hydrates a newer Turn 21 quarantine cleanly
  const fromStatus = tracker.syncFromStatus(
    {
      has_quarantine: true,
      pending_quarantine: {
        quarantine_id: "gemx_705_t21_123456",
        status: "pending",
        turn_index: 21,
        staged_files: ["agent/bin/audit_conduits.py"],
      },
    },
    scope
  );
  assert.equal(fromStatus.quarantineId, "gemx_705_t21_123456");
  assert.equal(tracker.syncFromStatus({ has_quarantine: false, pending_quarantine: null }, scope), null);
});

test("test_renderReceiptDrawer_expandAndJsDoc", () => {
  const doc = { createElement: (t) => makeNode(t), getSelection: () => ({ isCollapsed: true }) };
  const hud = {
    doc,
    blockStates: new Map([
      [
        "blk-rec-1",
        {
          receiptPrefix: "Applied",
          receiptData: {
            direct_files_written: ["agent/bin/magent.py"],
            quarantine_files_promoted: ["agent/bin/audit_conduits.py"],
            source_quarantine_id: "gemx_705_t21_123456",
            structured_records_applied: { total: 1, counts: { MEM: 1 }, ledger_paths: ["qs/data/memory/memories.jsonl"] },
            noop_identical_files: [],
            total_mutations: 3,
            op_receipts: [
              { op: "PATCH", rel_path: "agent/bin/magent.py", pre_sha8: "11111111", post_sha8: "22222222", line_delta: 4, bucket: "direct" },
              { op: "OVERLAY_PROMOTE", rel_path: "agent/bin/audit_conduits.py", pre_sha8: "none", post_sha8: "33333333", line_delta: 120, bucket: "quarantine" },
              { op: "MEM", rel_path: "qs/data/memory/memories.jsonl", pre_sha8: "44444444", post_sha8: "55555555", line_delta: 1, bucket: "structured" },
            ],
          },
        },
      ],
    ]),
  };
  const scope = makeNode("div");
  const bar = makeNode("div");
  scope.appendChild(bar);
  const block = { blockId: "blk-rec-1" };

  const drawer = IngestReceiptDrawer.renderReceiptDrawer(hud, block, bar, scope);
  assert.ok(drawer);
  assert.equal(drawer.getAttribute("data-gemx-injected"), "1");
  const toggle = drawer.querySelector('[data-gemx-receipt-toggle="blk-rec-1"]');
  const list = drawer.querySelector('[data-gemx-receipt-list="blk-rec-1"]');
  assert.match(toggle.textContent, /Applied 3 changes: 1 file \+ 1 promoted from quarantine \+ 1 MEM/);
  assert.equal(list.style.cssText, "display:none;");

  toggle.click();
  const expandedList = drawer.querySelector('[data-gemx-receipt-list="blk-rec-1"]');
  assert.match(expandedList.style.cssText, /display:flex/);
  assert.equal(expandedList.children.length, 3);
  assert.equal(expandedList.children[0].children[0].textContent, "[PATCH]");
  assert.equal(expandedList.children[0].children[1].textContent, "agent/bin/magent.py");
  assert.equal(expandedList.children[0].children[2].textContent, "+4L");
  assert.equal(expandedList.children[0].children[3].textContent, "sha:22222222");
  assert.equal(expandedList.children[1].children[0].textContent, "[OVERLAY_PROMOTE]");
  assert.equal(expandedList.children[2].children[0].textContent, "[MEM]");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/IngestReceiptDrawer.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "IngestReceiptDrawer.js"),
    []
  );
});
