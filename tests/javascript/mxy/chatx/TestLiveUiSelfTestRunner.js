import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { LiveUiSelfTestRunner } from "../../../../lib/javascript/mxy/chatx/LiveUiSelfTestRunner.js";

function makeNode(tag, attrs = {}, text = "") {
  const map = { ...attrs };
  const node = {
    tagName: String(tag || "DIV").toUpperCase(),
    id: String(attrs.id || ""),
    textContent: String(text || ""),
    innerText: String(text || ""),
    parentNode: null,
    children: [],
    clicks: 0,
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(map, k) ? String(map[k]) : null; },
    setAttribute(k, v) { map[k] = String(v); },
    appendChild(ch) { ch.parentNode = this; this.children.push(ch); return ch; },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); },
    closest(sel) {
      for (let c = this; c; c = c.parentNode) {
        if (String(sel).includes("wmc-gemx-root") && c.id === "wmc-gemx-root") return c;
        if (String(sel).includes("data-gemx-injected") && c.getAttribute("data-gemx-injected") !== null) return c;
      }
      return null;
    },
    click() { this.clicks += 1; if (typeof this.onClick === "function") this.onClick(this); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const toks = String(sel || "").split(",").map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matches = (n) => toks.some((t) => {
        if (t === ".ql-editor") return String(n.getAttribute("class") || "").includes("ql-editor");
        if (t.includes("button") && n.tagName === "BUTTON") return true;
        if (t.includes("bard-sidenav") && n.tagName === "BARD-SIDENAV") return true;
        if (t.includes("model-response") && n.tagName === "MODEL-RESPONSE") return true;
        if (t.includes("model-thoughts") && n.tagName === "MODEL-THOUGHTS") return true;
        if (t.includes("uploader-file-preview") && n.tagName === "UPLOADER-FILE-PREVIEW") return true;
        return false;
      });
      const walk = (cur) => { for (const c of cur.children) { if (matches(c)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
  };
  return node;
}

function makeLiveDoc(initialDraft = "Keep my draft") {
  const doc = makeNode("document");
  doc.appendChild(makeNode("bard-sidenav"));
  const editor = doc.appendChild(makeNode("div", { class: "ql-editor", contenteditable: "true" }, initialDraft));
  const turn = doc.appendChild(makeNode("model-response"));
  const showBtn = turn.appendChild(makeNode("button", { "aria-expanded": "false" }, "Show thinking"));
  showBtn.onClick = () => {
    const open = showBtn.getAttribute("aria-expanded") === "true";
    showBtn.setAttribute("aria-expanded", open ? "false" : "true");
    showBtn.textContent = open ? "Show thinking" : "Hide thinking";
  };
  return { doc, editor, showBtn };
}

test("test_runAll_pass", async () => {
  const { doc, editor, showBtn } = makeLiveDoc("User draft text");
  const messages = [];
  const notices = [];
  const snapshots = [];

  const runner = new LiveUiSelfTestRunner({
    doc,
    stepDelayMs: 0,
    onNotify: (msg, isErr) => notices.push({ msg, isErr: Boolean(isErr) }),
    onSnapshot: async (arg) => { snapshots.push(arg); return { ok: true, relPath: "tasks/data/ui_snapshots/s1.json" }; },
    runtimeMessenger: async (msg) => {
      messages.push(msg);
      if (msg.type === GemxConfig.MSG.INSPECT_MODE_IN_TAB) {
        return { ok: true, summary: "Open mode picker, currently Neon High" };
      }
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        return { verified: true, statusCode: "VERIFIED", activeSummary: "Neon " + msg.targetLevel };
      }
      if (msg.type === GemxConfig.MSG.STAGE_FILES_IN_TAB) {
        assert.equal(msg.shouldSend, false);
        const chip = doc.appendChild(makeNode("uploader-file-preview", {}, msg.fileSpecs[0].name));
        chip.appendChild(makeNode("button", { "aria-label": "Remove" }, "Remove"));
        editor.innerText = editor.innerText + "\n" + msg.promptSnippet;
        return { ok: true, staged: true, sent: false };
      }
      if (msg.type === GemxConfig.MSG.INJECT_PROMPT_IN_TAB) {
        assert.equal(msg.shouldSend, false);
        editor.innerText = msg.prompt;
        return { ok: true };
      }
      if (msg.type === GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY) {
        return { ok: true, identity: { email: "wade@hq.example.com", userIndex: 1, verified: true, conflict: false } };
      }
      return { ok: true };
    },
  });

  const res = await runner.runAll();
  assert.equal(res.ok, true);
  assert.equal(res.passedCount, 4);
  assert.equal(res.total, 4);
  assert.equal(snapshots.length, 0);
  assert.equal(editor.innerText, "User draft text");
  assert.equal(showBtn.getAttribute("aria-expanded"), "false");
  assert.equal(showBtn.clicks, 2);
  assert.equal(messages.some((m) => m.type === GemxConfig.MSG.STAGE_AND_SEND_IN_TAB || m.type === GemxConfig.MSG.TRIGGER_SEND_IN_TAB), false);
  const gears = messages.filter((m) => m.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB).map((m) => m.targetLevel);
  assert.deepEqual(gears, ["MED", "HIGH"]);
  assert.equal(notices[notices.length - 1].isErr, false);
  assert.match(notices[notices.length - 1].msg, /PASSED \(4\/4\)/);
});

test("test_runAll_snapshotOnFail", async () => {
  const { doc, editor } = makeLiveDoc("Preserve on fail");
  const notices = [];
  const snapshots = [];

  const runner = new LiveUiSelfTestRunner({
    doc,
    stepDelayMs: 0,
    onNotify: (msg, isErr) => notices.push({ msg, isErr: Boolean(isErr) }),
    onSnapshot: async (arg) => {
      snapshots.push(arg);
      return { ok: true, relPath: "tasks/data/ui_snapshots/fail_snap.json" };
    },
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.INSPECT_MODE_IN_TAB) {
        return { ok: true, summary: "Open mode picker, currently Neon Medium" };
      }
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) {
        return { verified: false, statusCode: "UNVERIFIED_PICKER_UI", logMsg: "Submenu collapsed" };
      }
      if (msg.type === GemxConfig.MSG.STAGE_FILES_IN_TAB) {
        return { ok: true, staged: true, sent: false };
      }
      if (msg.type === GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY) {
        return { ok: true, identity: { email: "wade@hq.example.com", userIndex: 0, verified: true } };
      }
      return { ok: true };
    },
  });

  const res = await runner.runAll();
  assert.equal(res.ok, false);
  assert.equal(res.passedCount, 3);
  assert.equal(res.checks[0].ok, false);
  assert.equal(snapshots.length, 1);
  assert.ok(String(snapshots[0].reason).includes("live_ui_selftest_failure:picker_roundtrip"));
  assert.equal(editor.innerText, "Preserve on fail");
  assert.equal(notices[notices.length - 1].isErr, true);
  assert.ok(notices[notices.length - 1].msg.includes("fail_snap.json"));
});

test("test_runFromHud_reentry", async () => {
  const { doc } = makeLiveDoc("Original");
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const notices = [];
  const hud = {
    doc,
    turns: [],
    showNotice: (msg, isErr) => notices.push({ msg, isErr: Boolean(isErr) }),
    triggerUiSnapshot: async () => ({ ok: true, relPath: "tasks/data/ui_snapshots/hud.json" }),
    runtimeMessenger: async (msg) => {
      if (msg.type === GemxConfig.MSG.INSPECT_MODE_IN_TAB) {
        await gate;
        return { ok: true, summary: "4 Neon High" };
      }
      if (msg.type === GemxConfig.MSG.ENSURE_THINKING_IN_TAB) return { verified: true };
      if (msg.type === GemxConfig.MSG.STAGE_FILES_IN_TAB) return { ok: true, staged: true, sent: false };
      if (msg.type === GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY) return { ok: true, identity: { email: "u@example.com", verified: true } };
      return { ok: true };
    },
  };

  const p1 = LiveUiSelfTestRunner.runFromHud(hud, { stepDelayMs: 0 });
  const p2 = await LiveUiSelfTestRunner.runFromHud(hud, { stepDelayMs: 0 });
  assert.equal(p2.busy, true);
  assert.equal(p2.ok, false);

  release();
  const r1 = await p1;
  assert.equal(r1.ok, true);
  assert.ok(notices.some((n) => /already running/i.test(n.msg)));
});
