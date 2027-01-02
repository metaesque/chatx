import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ChatAliasHelper } from "../../../../lib/javascript/mxy/chatx/ChatAliasHelper.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

function createMemoryStorage() {
  const store = {};
  return {
    data: store,
    async get(key) {
      return { [key]: store[key] };
    },
    async set(obj) {
      Object.assign(store, obj);
    },
  };
}

test("test_validateAttachTarget", () => {
  assert.deepEqual(ChatAliasHelper.validateAttachTarget(undefined), {
    ok: true,
    target: "new",
    alias: null,
    error: null,
  });
  assert.deepEqual(ChatAliasHelper.validateAttachTarget("CURRENT"), {
    ok: true,
    target: "current",
    alias: null,
    error: null,
  });
  assert.deepEqual(ChatAliasHelper.validateAttachTarget("alias:Mods-1"), {
    ok: true,
    target: "alias:mods-1",
    alias: "mods-1",
    error: null,
  });
  assert.equal(ChatAliasHelper.isAliasTarget("ALIAS:mc"), true);
  assert.equal(ChatAliasHelper.parseAliasTarget("ALIAS:mc"), "mc");
  assert.equal(ChatAliasHelper.parseAliasTarget("alias:new"), null);

  for (const bad of [42, "other", "alias:", "alias:9bad", "alias:a..b", "alias:current"]) {
    const res = ChatAliasHelper.validateAttachTarget(bad);
    assert.equal(res.ok, false, String(bad));
    assert.ok(res.error);
  }
});

test("test_formatPrimaryButtonLabel", () => {
  assert.equal(ChatAliasHelper.formatPrimaryButtonLabel("alias:mods", true), "🚀 Send to alias:mods");
  assert.equal(ChatAliasHelper.formatPrimaryButtonLabel("alias:mods", false), "📎 Stage in alias:mods");
  assert.equal(ChatAliasHelper.formatPrimaryButtonLabel("current", true), "🚀 Stage & Send Here");
  assert.equal(ChatAliasHelper.formatPrimaryButtonLabel("new", false), "📎 Open New Chat & Stage");
});

test("test_armPendingAliasBind_and_consume", async () => {
  const storage = createMemoryStorage();
  const armed = await ChatAliasHelper.armPendingAliasBind(storage, {
    tabId: 88,
    alias: "alias:MC",
    presetId: "mission_control",
    ttlMs: 60000,
    nowMs: 1000,
  });
  assert.equal(armed.alias, "mc");
  assert.equal(armed.tabId, 88);

  const peeked = await ChatAliasHelper.consumePendingAliasBind(storage, {
    tabId: 88,
    nowMs: 2000,
    peekOnly: true,
  });
  assert.equal(peeked.alias, "mc");

  const consumed = await ChatAliasHelper.consumePendingAliasBind(storage, {
    tabId: 88,
    nowMs: 2000,
  });
  assert.equal(consumed.alias, "mc");
  assert.equal(
    await ChatAliasHelper.consumePendingAliasBind(storage, { tabId: 88, nowMs: 2000 }),
    null
  );

  await ChatAliasHelper.armPendingAliasBind(storage, {
    tabId: 99,
    alias: "mods",
    ttlMs: 5000,
    nowMs: 1000,
  });
  assert.equal(
    await ChatAliasHelper.consumePendingAliasBind(storage, { tabId: 99, nowMs: 9000 }),
    null
  );
  assert.equal(
    await ChatAliasHelper.armPendingAliasBind(storage, { tabId: 55, alias: "new" }),
    null
  );
});

test("test_maybeBindMountedTab", async () => {
  const storage = createMemoryStorage();
  await ChatAliasHelper.armPendingAliasBind(storage, {
    tabId: 77,
    alias: "mc",
    presetId: "mission_control",
    nowMs: 1000,
  });
  const calls = [];
  const bridge = {
    async composerQueue(opts) {
      calls.push(opts);
      return { ok: true, data: { ok: true } };
    },
  };

  const rootRes = await ChatAliasHelper.maybeBindMountedTab({
    tabId: 77,
    url: "https://gemini.google.com/u/1/app",
    storage,
    bridgeClient: bridge,
    nowMs: 2000,
  });
  assert.equal(rootRes.bound, false);
  assert.equal(rootRes.reason, "chat_id_not_mounted");
  assert.equal(calls.length, 0);

  const boundRes = await ChatAliasHelper.maybeBindMountedTab({
    tabId: 77,
    url: "https://gemini.google.com/u/1/app/abc123def",
    storage,
    bridgeClient: bridge,
    nowMs: 3000,
  });
  assert.equal(boundRes.ok, true);
  assert.equal(boundRes.bound, true);
  assert.equal(boundRes.alias, "mc");
  assert.equal(boundRes.chatId, "abc123def");
  assert.equal(boundRes.chatScope, "/u/1/app/abc123def");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "alias");
  assert.equal(calls[0].chat_id, "abc123def");

  const secondRes = await ChatAliasHelper.maybeBindMountedTab({
    tabId: 77,
    url: "https://gemini.google.com/u/1/app/abc123def",
    storage,
    bridgeClient: bridge,
    nowMs: 4000,
  });
  assert.equal(secondRes.bound, false);
  assert.equal(secondRes.reason, "no_pending_alias");
});

test("test_resolveAliasTab", () => {
  const tabs = [
    { id: 10, chat_scope: "/u/0/app/other", url: "https://gemini.google.com/u/0/app/other" },
    { id: 20, chat_scope: "/u/1/app/mods_chat", url: "https://gemini.google.com/u/1/app/mods_chat" },
  ];
  const hit = ChatAliasHelper.resolveAliasTab(
    { target: "current", target_alias: "mods", chat_scope: "/app/mods_chat" },
    tabs
  );
  assert.equal(hit.ok, true);
  assert.equal(hit.tabId, 20);
  assert.equal(hit.alias, "mods");

  const miss = ChatAliasHelper.resolveAliasTab(
    { target: "current", target_alias: "mc", chat_scope: "/app/closed_chat", tab_id: 999 },
    tabs
  );
  assert.equal(miss.ok, false);
  assert.equal(miss.tabId, null);
  assert.match(miss.error, /No open Gemini tab matched alias 'mc'/);
  assert.match(miss.error, /chatx_ctl\.py alias set mc/);
});

test("test_flow_hygiene", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const modPath = path.resolve(here, "../../../../lib/javascript/mxy/chatx/ChatAliasHelper.js");
  const src = fs.readFileSync(modPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(src, "ChatAliasHelper.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(src, "ChatAliasHelper.js")[violKey], []);
});
