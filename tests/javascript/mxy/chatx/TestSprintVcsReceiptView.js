import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintVcsReceiptView } from "../../../../lib/javascript/mxy/chatx/SprintVcsReceiptView.js";

function makeMockEl(tag = "div") {
  const listeners = new Map();
  return {
    tagName: String(tag).toUpperCase(),
    id: "",
    type: "",
    className: "",
    textContent: "",
    disabled: false,
    style: { cssText: "" },
    children: [],
    parentElement: null,
    appendChild(ch) {
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    },
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    },
    querySelector(sel) {
      const targetId = String(sel || "").startsWith("#") ? String(sel).slice(1) : "";
      const walk = (n) => {
        for (const ch of n.children) {
          if (targetId && ch.id === targetId) return ch;
          const sub = walk(ch);
          if (sub) return sub;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(ev, fn) {
      listeners.set(ev, fn);
    },
    async trigger(ev) {
      const fn = listeners.get(ev);
      if (fn) return await fn({ target: this });
      return undefined;
    },
  };
}

test("test_formatReceiptText", () => {
  const sealed = {
    ok: true,
    branch: "sprint/CHELAX-GITHUB-1",
    commit_sha12: "a1b2c3d4e5f6",
    provider: "github",
    remote: "origin",
    pushed_at: "2026-12-18T18:00:00Z",
  };
  assert.equal(
    SprintVcsReceiptView.formatReceiptText(sealed, "CHELAX-GITHUB-1"),
    "Sealed sprint/CHELAX-GITHUB-1 (a1b2c3d4e5f6) | pushed"
  );
  assert.equal(SprintVcsReceiptView.formatProviderBadge(sealed), "github/origin");
  assert.equal(
    SprintVcsReceiptView.formatReceiptText(null, "CHELAX-GITHUB-1"),
    "VCS: sprint/CHELAX-GITHUB-1 not sealed"
  );
});

test("test_mountReceipt_seal", async () => {
  const ledgerCalls = [];
  const notices = [];
  const doc = { createElement: (t) => makeMockEl(t) };
  const ctrl = {
    state: {
      plan: { sprint_id: "CHELAX-GITHUB-1" },
      vcsSeal: null,
    },
    bridge: {
      async sprintLedger(payload) {
        ledgerCalls.push(payload);
        return {
          ok: true,
          data: {
            ok: true,
            vcs_seal: {
              ok: true,
              sprint_id: "CHELAX-GITHUB-1",
              branch: "sprint/CHELAX-GITHUB-1",
              commit_sha12: "deadbeef1234",
              provider: "github",
              remote: "origin",
            },
          },
        };
      },
    },
  };

  const drawer = makeMockEl("div");
  const bar = SprintVcsReceiptView.mountReceipt(drawer, ctrl, {
    doc,
    onNotify: (msg, isErr) => notices.push({ msg, isErr }),
  });
  assert.ok(bar);
  const btn = drawer.querySelector(`#${SprintVcsReceiptView.BTN_SEAL_ID}`);
  assert.equal(btn.textContent, "Seal Sprint");

  await btn.trigger("click");
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].op, "git_seal");
  assert.equal(ledgerCalls[0].sprintId, "CHELAX-GITHUB-1");
  assert.equal(ctrl.state.vcsSeal.commit_sha12, "deadbeef1234");
  assert.equal(btn.textContent, "Re-Seal");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].isErr, false);
});

test("test_flow_staticChecks", () => {
  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintVcsReceiptView.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintVcsReceiptView.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintVcsReceiptView.js")[violKey], []);
});
