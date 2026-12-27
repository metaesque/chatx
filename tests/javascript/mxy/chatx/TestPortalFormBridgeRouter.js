import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PortalFormBridgeRouter } from "../../../../lib/javascript/mxy/chatx/PortalFormBridgeRouter.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function mkMockChrome(opts = {}) {
  const store = {};
  const listeners = { action: [], ctx: [], removed: [], winRemoved: [] };
  const createdMenus = [];
  const createdWindows = [];
  const execCalls = [];
  const tabsUpdated = [];
  const grantedOrigins = new Set(opts.grantedOrigins || []);
  const tabsList = opts.tabs || [
    { id: 10, windowId: 1, title: "Gemini", url: "https://gemini.google.com/app/chat1", active: false },
    { id: 20, windowId: 1, title: "AAFC Grant Portal", url: "https://portal.agr.gc.ca/apply", active: true },
    { id: 30, windowId: 1, title: "Extensions", url: "chrome://extensions", active: false },
  ];
  const chromeApi = {
    runtime: {
      lastError: null,
      getURL: (rel) => `chrome-extension://testid/${rel}`,
    },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) {
            if (store[k] !== undefined) out[k] = store[k];
          }
          cb?.(out);
        },
        set(obj, cb) {
          Object.assign(store, obj);
          cb?.();
        },
      },
    },
    contextMenus: {
      remove(_id, cb) { cb?.(); },
      create(spec, cb) { createdMenus.push(spec); cb?.(); },
      onClicked: { addListener: (fn) => listeners.ctx.push(fn) },
    },
    action: { onClicked: { addListener: (fn) => listeners.action.push(fn) } },
    windows: {
      create(spec, cb) {
        const win = { id: 900 + createdWindows.length, ...spec };
        createdWindows.push(win);
        cb?.(win);
      },
      onRemoved: { addListener: (fn) => listeners.winRemoved.push(fn) },
    },
    tabs: {
      query(_q, cb) { cb?.(tabsList); },
      get(tabId, cb) { cb?.(tabsList.find((t) => t.id === Number(tabId)) || null); },
      update: async (id, patch) => { tabsUpdated.push([id, patch]); return { id, ...patch }; },
      captureVisibleTab(_winId, _fmt, cb) { cb?.("data:image/png;base64,iVBORw0KGgo="); },
      onRemoved: { addListener: (fn) => listeners.removed.push(fn) },
    },
    scripting: {
      executeScript: async (spec) => {
        execCalls.push(spec);
        if (opts.onExecuteScript) return [{ result: opts.onExecuteScript(spec) }];
        return [{ result: { ok: true, url: "https://portal.agr.gc.ca/apply", title: "AAFC Grant Portal", total_fields: 2, fields: [] } }];
      },
    },
  };
  if (opts.enforcePermissions) {
    chromeApi.permissions = {
      contains(query, cb) {
        const origins = Array.isArray(query?.origins) ? query.origins : [];
        cb?.(origins.every((o) => grantedOrigins.has(o)));
      },
    };
  }
  return { store, listeners, createdMenus, createdWindows, execCalls, tabsUpdated, grantedOrigins, chromeApi };
}

test("test_isExternalPortalUrl", () => {
  assert.equal(PortalFormBridgeRouter.isExternalPortalUrl("https://portal.agr.gc.ca/apply"), true);
  assert.equal(PortalFormBridgeRouter.isExternalPortalUrl("http://localhost:8080/form"), true);
  assert.equal(PortalFormBridgeRouter.isExternalPortalUrl("https://gemini.google.com/app/abc"), false);
  assert.equal(PortalFormBridgeRouter.isExternalPortalUrl("chrome://extensions"), false);
});

test("test_toOriginPattern", () => {
  assert.equal(
    PortalFormBridgeRouter.toOriginPattern("https://portal-portail.agr.gc.ca/account-dossier/en/app?x=1"),
    "https://portal-portail.agr.gc.ca/*"
  );
  assert.equal(PortalFormBridgeRouter.toOriginPattern("http://127.0.0.1:8080/form"), "http://127.0.0.1:8080/*");
  assert.equal(PortalFormBridgeRouter.toOriginPattern("https://gemini.google.com/app/abc"), "");
  assert.equal(PortalFormBridgeRouter.toOriginPattern("chrome://extensions"), "");
});

test("test_linkPortalToGemini_prune", async () => {
  const { chromeApi } = mkMockChrome();
  const router = new PortalFormBridgeRouter({ chromeApi });
  const linked = await router.linkPortalToGemini(20, {
    portalUrl: "https://portal.agr.gc.ca/apply",
    portalTitle: "AAFC Portal",
    geminiTabId: 10,
    chatScope: "/app/chat1",
    title: "Grant Prep",
  });
  assert.equal(linked.ok, true);
  assert.equal((await router.getLink({ portalTabId: 20 })).chatScope, "/app/chat1");
  assert.equal((await router.getLink({ geminiTabId: 10 })).portalTabId, 20);
  assert.equal((await router.pruneTabLink(10)).pruned, 1);
  assert.equal(await router.getLink({ portalTabId: 20 }), null);
});

test("test_listOpenPortalTabs", async () => {
  const { chromeApi } = mkMockChrome();
  const router = new PortalFormBridgeRouter({ chromeApi });
  await router.linkPortalToGemini(20, { geminiTabId: 10, chatScope: "/app/chat1" });
  const res = await router.listOpenPortalTabs();
  assert.equal(res.ok, true);
  assert.equal(res.tabs.length, 1);
  assert.equal(res.tabs[0].tabId, 20);
  assert.equal(res.tabs[0].link.geminiTabId, 10);
});

test("test_capturePortalToGemini_png", async () => {
  const { chromeApi, execCalls } = mkMockChrome();
  const stagedPayloads = [];
  const router = new PortalFormBridgeRouter({
    chromeApi,
    stageAndSendFn: async (msg, sender) => {
      stagedPayloads.push({ msg, senderTabId: sender?.tab?.id });
      return { ok: true };
    },
  });
  const res = await router.capturePortalToGemini({
    portalTabId: 20,
    geminiTabId: 10,
    chatScope: "/app/chat1",
    includeScreenshot: true,
    promptText: "Fill grant form",
  });
  assert.equal(res.ok, true);
  assert.equal(res.staged, true);
  assert.equal(res.screenshotAttached, true);
  assert.equal(execCalls.length, 1);
  assert.equal(stagedPayloads[0].msg.fileSpecs[1].mimeType, "image/png");
});

test("test_pushFormToPortal_fill", async () => {
  const { chromeApi, execCalls, tabsUpdated } = mkMockChrome({
    onExecuteScript: (spec) => {
      if (spec.args?.[0]?.action === "mount") return { ok: true, fieldCount: 1, copyOnlyCount: 0 };
      if (spec.args?.[0]?.action === "undo") return { ok: true, restoredCount: 1, remainingBatches: 0 };
      return { ok: true, counts: { filled: 1 }, undoAvailable: true };
    },
  });
  const router = new PortalFormBridgeRouter({ chromeApi });
  const pushed = await router.pushFormToPortal(20, { form_title: "Grant", fields: [{ field_id: "org", value: "HCIP" }] }, { focusPortalTab: true });
  assert.equal(pushed.ok, true);
  assert.deepEqual(tabsUpdated, [[20, { active: true }]]);
  assert.equal(execCalls[0].world, undefined);
  assert.equal((await router.runFillerInPortal(20, "fill", [{ field_id: "org", value: "HCIP" }])).counts.filled, 1);
  assert.equal(execCalls[1].world, "MAIN");
  assert.equal((await router.runFillerInPortal(20, "undo")).restoredCount, 1);
  assert.equal(execCalls[2].world, "MAIN");
  assert.equal(execCalls.length, 3);
});

test("test_loadCapturePromptText_catalog", async () => {
  const { chromeApi } = mkMockChrome();
  const fetchedUrls = [];
  const router = new PortalFormBridgeRouter({
    chromeApi,
    fetchFn: async (url) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        async json() {
          return {
            prompts: {
              portal_form_capture: { text: "# Portal Form Capture\nUse [FORM] schema." },
            },
          };
        },
      };
    },
  });
  const first = await router.loadCapturePromptText();
  const second = await router.loadCapturePromptText();
  assert.match(first, /Portal Form Capture/);
  assert.equal(second, first);
  assert.deepEqual(fetchedUrls, ["chrome-extension://testid/data/prompts_catalog.json"]);

  const offlineRouter = new PortalFormBridgeRouter({
    chromeApi,
    fetchFn: async () => ({ ok: false }),
  });
  const fb = await offlineRouter.loadCapturePromptText();
  assert.match(fb, /schema_version/);
  assert.match(fb, /fields array/);
});

test("test_ensureOriginPermission_popup", async () => {
  const { chromeApi, createdWindows, listeners, execCalls, grantedOrigins } = mkMockChrome({ enforcePermissions: true });
  const router = new PortalFormBridgeRouter({ chromeApi, grantTimeoutMs: 2000 });
  router.install(chromeApi);

  const capPromise = router.capturePortalToGemini({ portalTabId: 20, geminiTabId: 10 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(createdWindows.length, 1);
  const urlObj = new URL(createdWindows[0].url);
  assert.equal(urlObj.pathname, "/ext/portal_grant.html");
  assert.equal(urlObj.searchParams.get("origin"), "https://portal.agr.gc.ca/*");
  const grantId = urlObj.searchParams.get("grantId");

  grantedOrigins.add("https://portal.agr.gc.ca/*");
  router.handleBackgroundMessage(
    { type: PortalFormBridgeRouter.MSG.GRANT_COMPLETE, grantId, granted: true },
    {},
    () => {}
  );
  const capRes = await capPromise;
  assert.equal(capRes.ok, true);
  assert.equal(execCalls.length, 1);

  grantedOrigins.clear();
  const closedPromise = router.pushFormToPortal(20, { fields: [{ field_id: "org", value: "HCIP" }] });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(createdWindows.length, 2);
  for (const fn of listeners.winRemoved) fn(createdWindows[1].id);
  const closedRes = await closedPromise;
  assert.equal(closedRes.ok, false);
  assert.equal(closedRes.permissionDenied, true);
  assert.equal(execCalls.length, 1);
});

test("test_handleBackgroundMessage", async () => {
  const { chromeApi, createdMenus, listeners } = mkMockChrome();
  const router = new PortalFormBridgeRouter({ chromeApi });
  router.install(chromeApi);
  assert.equal(createdMenus.length, 1);
  assert.equal(listeners.action.length, 1);
  assert.equal(listeners.ctx.length, 1);

  assert.equal(router.handleBackgroundMessage({ type: "UNRELATED_MSG" }, {}, () => {}), null);
  const listReply = await new Promise((resolve) => {
    const handled = router.handleBackgroundMessage(
      { type: PortalFormBridgeRouter.MSG.LIST_PORTAL_TABS },
      { tab: { id: 10 } },
      resolve
    );
    assert.equal(handled, true);
  });
  assert.equal(listReply.ok, true);
  assert.equal(listReply.tabs.length, 1);
});

test("test_install_lastError", () => {
  const events = [];
  const readsByPhase = { remove: 0, create: 0 };
  let phase = "idle";
  let currentLastError = null;
  let pendingRemoveCb = null;
  const runtime = {};
  Object.defineProperty(runtime, "lastError", {
    get() {
      if (phase === "remove" || phase === "create") readsByPhase[phase] += 1;
      return currentLastError;
    },
  });
  const chromeApi = {
    runtime,
    contextMenus: {
      remove(id, cb) { events.push(["remove", id]); pendingRemoveCb = cb; },
      create(spec, cb) {
        events.push(["create", spec.id]);
        assert.equal(typeof cb, "function");
        phase = "create";
        currentLastError = { message: "Duplicate menu item " + spec.id };
        cb();
        phase = "idle";
        currentLastError = null;
      },
      onClicked: { addListener() {} },
    },
    action: { onClicked: { addListener() {} } },
    tabs: { onRemoved: { addListener() {} } },
  };
  const router = new PortalFormBridgeRouter({ chromeApi });
  router.install(chromeApi);
  assert.deepEqual(events, [["remove", PortalFormBridgeRouter.CONTEXT_MENU_ID]]);
  phase = "remove";
  currentLastError = { message: "Cannot find menu item with id " + PortalFormBridgeRouter.CONTEXT_MENU_ID };
  pendingRemoveCb();
  phase = "idle";
  currentLastError = null;
  assert.deepEqual(events, [
    ["remove", PortalFormBridgeRouter.CONTEXT_MENU_ID],
    ["create", PortalFormBridgeRouter.CONTEXT_MENU_ID],
  ]);
  assert.ok(readsByPhase.remove >= 1);
  assert.ok(readsByPhase.create >= 1);
});

test("test_install_staticSw", () => {
  const swCheck = ServiceWorkerImportVerifier.verifyServiceWorkerGraph(GEMX_ROOT, "ext/background.js");
  assert.equal(swCheck.ok, true, JSON.stringify(swCheck.violations));
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/PortalFormBridgeRouter.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "PortalFormBridgeRouter.js"), []);
  const grantSrc = fs.readFileSync(path.join(GEMX_ROOT, "ext/portal_grant.js"), "utf8");
  assert.deepEqual(findJsDocViolationsInSource(grantSrc, "portal_grant.js"), []);
});
