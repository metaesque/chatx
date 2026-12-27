import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintTitlePin } from "../../../../lib/javascript/mxy/chatx/SprintTitlePin.js";

function makeFakeDoc(initialTitle = "Google Gemini") {
  const titleEl = { textContent: initialTitle };
  return {
    title: initialTitle,
    head: { tagName: "HEAD" },
    documentElement: { tagName: "HTML" },
    titleEl,
    querySelector(sel) {
      return String(sel || "").includes("title") ? titleEl : null;
    },
  };
}

function makeEventWin(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      listeners.get(ev)?.delete(fn);
    },
    listenerCount(ev) {
      return listeners.get(ev)?.size || 0;
    },
    emit(ev) {
      for (const fn of Array.from(listeners.get(ev) || [])) fn({ type: ev });
    },
  };
}

test("test_formatTitle_canonical", () => {
  assert.equal(
    SprintTitlePin.formatTitle({
      target_projects: ["config", "chatx", "core"],
      sprint_id: "CHELAX-DOM-HARV",
    }),
    "chatx: Sprint CHELAX-DOM-HARV"
  );
  assert.equal(
    SprintTitlePin.formatTitle({
      plan: { primary_project: "core", sprint_id: "PICKER-1" },
    }),
    "core: Sprint PICKER-1"
  );
  assert.equal(SprintTitlePin.formatTitle("chatx: Sprint CUSTOM-1"), "chatx: Sprint CUSTOM-1");
  assert.equal(SprintTitlePin.formatTitle({ target_projects: ["chatx"] }), "");
  assert.equal(
    SprintTitlePin.extractChatId("https://gemini.google.com/u/1/app/AbC123Def"),
    "abc123def"
  );
});

test("test_pin_reasserts", () => {
  const doc = makeFakeDoc("Gemini");
  let obsCb = null;
  let observedTarget = null;
  let disconnected = false;
  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe(target) { observedTarget = target; }
    disconnect() { disconnected = true; }
  }
  const pin = new SprintTitlePin({ doc, MutationObserverCtor: FakeObserver });
  const res = pin.pin({ target_projects: ["chatx"], sprint_id: "CHELAX-DOM-HARV" });
  assert.equal(res.pinned, true);
  assert.equal(res.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(doc.titleEl.textContent, "chatx: Sprint CHELAX-DOM-HARV");
  assert.equal(observedTarget, doc.titleEl);

  doc.title = "Google Gemini";
  obsCb();
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");

  doc.title = "Another SPA Reset";
  assert.equal(pin.ensurePinned(), true);
  assert.equal(doc.title, "chatx: Sprint CHELAX-DOM-HARV");

  pin.unpin({ restorePrevious: true });
  assert.equal(disconnected, true);
  assert.equal(doc.title, "Gemini");
});

test("test_syncSidebarTitleOnce_pending", async () => {
  const doc = makeFakeDoc("Gemini");
  const win = { location: { href: "https://gemini.google.com/u/1/app", pathname: "/u/1/app" } };
  const calls = [];
  const pin = new SprintTitlePin({
    doc,
    win,
    renameSidebarFn: async (opts) => {
      calls.push(opts);
      return { ok: true, renamed: true };
    },
  });

  const pending = await pin.syncSidebarTitleOnce({ target_projects: ["chatx"], sprint_id: "CHELAX-DOM-HARV" });
  assert.equal(pending.ok, false);
  assert.equal(pending.pending, true);
  assert.equal(pending.reason, "chat_id_pending");
  assert.equal(calls.length, 0);

  win.location.pathname = "/u/1/app/chat99aa";
  win.location.href = "https://gemini.google.com/u/1/app/chat99aa";
  const first = await pin.syncSidebarTitleOnce({ target_projects: ["chatx"], sprint_id: "CHELAX-DOM-HARV" });
  assert.equal(first.ok, true);
  assert.equal(first.renamed, true);
  assert.equal(first.chatId, "chat99aa");
  assert.equal(calls.length, 1);

  const dup = await pin.syncSidebarTitleOnce({ target_projects: ["chatx"], sprint_id: "CHELAX-DOM-HARV" });
  assert.equal(dup.ok, true);
  assert.equal(dup.skipped, true);
  assert.equal(calls.length, 1);
});

test("test_syncForSprint_relay", async () => {
  const doc = makeFakeDoc("Gemini");
  const win = { location: { href: "https://gemini.google.com/app/deadbeef", pathname: "/app/deadbeef" } };
  const messages = [];
  const pin = new SprintTitlePin({
    doc,
    win,
    runtimeMessenger: async (msg) => {
      messages.push(msg);
      return { ok: true, renamed: true };
    },
  });

  const out = await pin.syncForSprint({
    plan: { sprint_id: "CHELAX-DOM-HARV", target_projects: ["core", "chatx"] },
  });
  assert.equal(out.pinned, true);
  assert.equal(doc.title, "core: Sprint CHELAX-DOM-HARV");
  assert.equal(out.sidebar.ok, true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "GEMX_RENAME_CHAT_SIDEBAR");
  assert.equal(messages[0].title, "core: Sprint CHELAX-DOM-HARV");
  assert.equal(messages[0].chatId, "deadbeef");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/SprintTitlePin.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "SprintTitlePin.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(srcText, "SprintTitlePin.js")[violKey], []);
});

test("test_dispose_pagehide", () => {
  const doc = makeFakeDoc("Google Gemini");
  const win = makeEventWin();
  let created = 0;
  let disconnected = 0;
  class TrackingObserver {
    constructor() { created += 1; }
    observe() {}
    disconnect() { disconnected += 1; }
  }
  const pin = new SprintTitlePin({ doc, win, MutationObserverCtor: TrackingObserver });
  assert.equal(pin.pin({ target_projects: ["chatx"], sprint_id: "MEM-1" }).pinned, true);
  assert.equal(created, 1);
  assert.equal(win.listenerCount("pagehide"), 1);

  // Unpin detaches both observer and pagehide listener but allows re-pinning before dispose.
  pin.unpin({ restorePrevious: true });
  assert.equal(disconnected, 1);
  assert.equal(win.listenerCount("pagehide"), 0);
  assert.equal(doc.title, "Google Gemini");

  assert.equal(pin.pin({ target_projects: ["chatx"], sprint_id: "MEM-2" }).pinned, true);
  assert.equal(created, 2);
  assert.equal(win.listenerCount("pagehide"), 1);

  // Pagehide triggers idempotent dispose(), preventing any observer leaks or post-dispose re-pin.
  win.emit("pagehide");
  assert.equal(disconnected, 2);
  assert.equal(win.listenerCount("pagehide"), 0);
  assert.equal(pin.dispose(), false);
  assert.equal(disconnected, 2);
  assert.equal(pin.pin({ target_projects: ["chatx"], sprint_id: "MEM-3" }).pinned, false);
  assert.equal(pin.ensurePinned(), false);
  assert.equal(created, 2);
  assert.equal(win.listenerCount("pagehide"), 0);
});
