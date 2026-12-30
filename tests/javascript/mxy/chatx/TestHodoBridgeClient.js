import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { HodoBridgeClient } from "../../../../lib/javascript/mxy/chatx/HodoBridgeClient.js";

test("HodoBridgeClient extracts manifest entries, caches lastStatusData, calls v1.13.2+ endpoints including countTokens and archiveChat/archiveTurn, and handles context invalidation", async () => {
  assert.ok(typeof GemxConfig.FALLBACK_VERSION === "string" && GemxConfig.FALLBACK_VERSION.startsWith("1.13."));
  const paddingComments = "# comment padding line\n".repeat(1200);
  const sampleBundle = [
      "# METACLAW MULTI-FILE PACK", paddingComments, "# Manifest  :",
      "  - AGENTS.md                                                |    95 lines |    3,810 B | sha256:aaaaaaaa1111",
      "  - tasks/docs/AGENTS.md                                      |    20 lines |    1,277 B | sha256:7312880e4e93",
      "  - tasks/bin/sync_todos.py                                   |   263 lines |   11,759 B | sha256:d714353521ca",
      "", "=".repeat(88), "FILE: AGENTS.md (95 lines, 3,810 bytes)", "=".repeat(88), "# Body"
  ].join("\n");

  const entries = HodoBridgeClient.parseBundleManifestEntries(sampleBundle);
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[0], {
    rel_path: "AGENTS.md",
    lines: 95,
    bytes: 3810,
    sha256_12: "aaaaaaaa1111",
  });

  const hashes = HodoBridgeClient.parseBundleManifestHashes(sampleBundle);
  assert.deepEqual(hashes, {
    "AGENTS.md": "aaaaaaaa1111",
    "tasks/docs/AGENTS.md": "7312880e4e93",
    "tasks/bin/sync_todos.py": "d714353521ca",
  });

  const seenRequests = [];
  const mockFetch = async (url, init) => {
    seenRequests.push({ url, init });
    if (url.endsWith("/count-tokens")) {
      return {
          ok: true, status: 200, async json() { return { ok: true, tokens: 7, total_tokens: 7,
          token_count_source: "gemini_rust_tokenizer", }; }
      };
    }
    if (url.endsWith("/reconcile-sprint")) {
      return {
          ok: true, status: 200, async json() { return {
          ok: true, sprint_id: "sprint-2a-1", started_at_epoch: 1763950000.0,
          verified_files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"], missing_files: [],
          updated_sha12: { "chatx/lib/javascript/mxy/chatx/GemxConfig.js": "abcdef012345", },
          file_states: [], pending_parts: [], has_incomplete_parts: false,
          assembled_part_receipts: [], has_quarantine: false }; }
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          active_version: 11,
          shorthand: "@chat:demo_chat",
          pending_sprint_launch: {
              launch_id: "launch-demo-123", kind: "seed", sprint_id: "sprint-2"
          },
          pending_parts: [],
          has_incomplete_parts: false,
          assembled_part_receipts: [],
          prompts: { triage_track_b: { content: "ok" } },
          file_specs: [{ name: "handoff_pack.txt", sha256_12: "1234567890ab" }],
          formatted_reply: "### `[READ]` Workspace File Results\n",
          claimed: true,
          rel_path: "tasks/data/LAST_SPRINT_ACTIONS.md",
          test_result: { ran: true, ok: true, projects: ["core", "tasks", "chatx"] },
        };
      },
    };
  };

  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766/",
    fetchFn: mockFetch,
  });

  const stRes = await client.getStatus();
  assert.equal(stRes.ok, true);
  assert.equal(seenRequests[0].url, "http://127.0.0.1:8766/status");
  assert.equal(client.lastStatusData.pending_sprint_launch.launch_id, "launch-demo-123");

  const ping = await client.ping();
  assert.equal(ping.ok, true);
  assert.equal(seenRequests[1].init.headers["X-WMC-Hodo-Client"], "gemx-v1");

  const promptsRes = await client.getPrompts();
  assert.equal(promptsRes.ok, true);

  const readArrRes = await client.readFiles(["WORKSPACE_INVENTORY.md", "Makefile"]);
  assert.equal(readArrRes.ok, true);
  assert.deepEqual(JSON.parse(seenRequests[3].init.body), {
    files: ["WORKSPACE_INVENTORY.md", "Makefile"],
  });

  const readRawRes = await client.readFiles({ rawText: "[READ]\nAGENTS.md\n[/READ]" });
  assert.equal(readRawRes.ok, true);
  assert.deepEqual(JSON.parse(seenRequests[4].init.body), {
    raw_text: "[READ]\nAGENTS.md\n[/READ]",
  });

  const recCamel = await client.reconcileSprint({
    sprintId: "sprint-2a-1",
    startedAtEpoch: 1763950000000,
    expectedFiles: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
  });
  assert.equal(recCamel.ok, true);
  assert.deepEqual(JSON.parse(seenRequests[5].init.body), {
    sprint_id: "sprint-2a-1",
    started_at_epoch: 1763950000000,
    expected_files: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
  });

  const claimRes = await client.claimSprintLaunch("launch-demo-123");
  assert.equal(claimRes.ok, true);

  const completeRes = await client.completeSprint({
    sprintId: "sprint-1.5",
    title: "Sprint 1.5",
    completedBatches: ["1", "2"],
    manualActions: [{ title: "Reload GemX", command: "chrome://extensions" }],
  });
  assert.equal(completeRes.ok, true);

  const packRes = await client.packFiles({
    files: ["WORKSPACE_INTERFACE.md", "@chat:demo_chat"],
    mode: "auto",
    packName: "handoff_pack.txt",
  });
  assert.equal(packRes.ok, true);

  const ing = await client.ingestCapture("[TODO]\n- [ ] x\n[/TODO]", {
    runTests: true,
    authorizedControlPlaneFiles: ["Makefile", "chatx/package.json"],
    mergeQuarantine: true,
    syncCommonTargets: ["chatx"],
    sprintId: "sprint-2c-r4b",
    symbolBaseHashes: { "todo/Demo.py#Demo.run": "abcdef123456" },
  });
  assert.equal(ing.ok, true);
  const ingBody = JSON.parse(seenRequests[9].init.body);
  assert.equal(ingBody.sprint_id, "sprint-2c-r4b");
  assert.deepEqual(ingBody.symbol_base_hashes, { "todo/Demo.py#Demo.run": "abcdef123456" });

  const archChatRes = await client.archiveChat({
    chat_id: "demo_chat",
    turns: [{ turn_index: 1, prompt_markdown: "hi", response_markdown: "ok" }],
  });
  assert.equal(archChatRes.ok, true);
  assert.equal(seenRequests[10].url, "http://127.0.0.1:8766/archive-chat");

  const archTurnRes = await client.archiveTurn({
    chat_id: "demo_chat",
    turn_index: 2,
    prompt_markdown: "next",
    response_markdown: "done",
  });
  assert.equal(archTurnRes.ok, true);
  assert.equal(seenRequests[11].url, "http://127.0.0.1:8766/archive-turn");

  const quarRes = await client.applyQuarantine({
    sourceLabel: "gemx-quar-t4",
    sprintId: "sprint-2c-r4b",
    runTests: false,
  });
  assert.equal(quarRes.ok, true);
  assert.equal(JSON.parse(seenRequests[12].init.body).sprint_id, "sprint-2c-r4b");

  const tokStrRes = await client.countTokens("hello rust tokenizer", { isCode: true });
  assert.equal(tokStrRes.ok, true);
  assert.equal(tokStrRes.data.tokens, 7);
  assert.equal(seenRequests[13].url, "http://127.0.0.1:8766/count-tokens");
  assert.deepEqual(JSON.parse(seenRequests[13].init.body), {
    text: "hello rust tokenizer",
    is_code: true,
  });

  const tokArrRes = await client.countTokens(["a", "b"], {
    preferOnline: false,
    model: "gemini-2.5-pro",
  });
  assert.equal(tokArrRes.ok, true);
  assert.deepEqual(JSON.parse(seenRequests[14].init.body), {
    texts: ["a", "b"],
    prefer_online: false,
    model: "gemini-2.5-pro",
  });

  const tokObjRes = await client.countTokens({
    prompt_markdown: "p",
    thinking_markdown: "t",
    response_markdown: "r",
  });
  assert.equal(tokObjRes.ok, true);
  assert.deepEqual(JSON.parse(seenRequests[15].init.body), {
    prompt_markdown: "p",
    thinking_markdown: "t",
    response_markdown: "r",
  });

  const invalidatedClient = new HodoBridgeClient({
    runtimeMessenger: async () => {
      throw new Error("Extension context invalidated.");
    },
  });
  const invRes = await invalidatedClient.ping();
  assert.equal(invRes.ok, false);
  assert.equal(invRes.invalidated, true);
  assert.match(invRes.error, /Cmd\+R/);

  const offlineClient = new HodoBridgeClient({
    fetchFn: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  offlineClient.lastStatusData = { active_version: 11 };
  const offRes = await offlineClient.getStatus();
  assert.equal(offRes.ok, false);
  assert.equal(offRes.offline, true);
  assert.equal(offlineClient.lastStatusData, null);
});

test("HodoBridgeClient forwards session/tab/chat_scope provenance and intermediate changed_files on POST /run-tests while omitting changed_files on full Stage-4 runs", async () => {
  const calls = [];
  let dynamicScope = "/app/chat-live-1";

  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    fetchFn: async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, shorthand: "@issue:latest" };
        },
      };
    },
  });

  client.setSessionContext({
    tabId: 88,
    getChatScope: () => dynamicScope,
  });
  assert.equal(client.sessionId, "gemx:88");
  assert.equal(client.tabId, 88);

  await client.sessionSync({
    sprintId: "sprint-2a3",
    batchId: "4A",
    status: "RUNNING",
    turnCount: 6,
    compacted: false,
    expectedFiles: ["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
    readFiles: ["AGENTS.md"],
  });
  assert.equal(calls[0].url, "http://127.0.0.1:8766/session-sync");

  await client.readWorkspaceFile("AGENTS.md");
  assert.equal(calls[1].body.session_id, "gemx:88");

  await client.readFiles(["Makefile#all"]);
  assert.equal(calls[2].body.session_id, "gemx:88");

  await client.packFiles({ files: ["AGENTS.md"], packName: "seed_pack.txt" });
  assert.equal(calls[3].body.session_id, "gemx:88");

  dynamicScope = "/app/chat-live-2";
  await client.releaseLeases({ reason: "tab_closed", removeSession: true });
  assert.equal(calls[4].body.chat_scope, "/app/chat-live-2");

  await client.ackTestRun({ mtime: 1764000123.5 });
  assert.equal(calls[5].body.session_id, "gemx:88");
  assert.equal(calls[5].body.chat_scope, "/app/chat-live-2");

  await client.sprintLedger({ op: "start_here", sprintId: "sprint-2a3", batchId: "4B" });
  assert.equal(calls[6].body.session_id, "gemx:88");

  await client.archiveTurn({ chat_id: "chat-live-2", turn_index: 1 });
  assert.equal(calls[7].url, "http://127.0.0.1:8766/archive-turn");
  assert.equal(calls[7].body.session_id, "gemx:88");
  assert.equal(calls[7].body.chat_scope, "/app/chat-live-2");

  await client.getStatus();
  assert.equal(
    calls[8].url,
    "http://127.0.0.1:8766/status?session_id=gemx%3A88&tab_id=88&chat_scope=%2Fapp%2Fchat-live-2"
  );

  await client.getLastTestOutput({ chatScope: "/app/override-chat" });
  assert.equal(
    calls[9].url,
    "http://127.0.0.1:8766/test-output?session_id=gemx%3A88&tab_id=88&chat_scope=%2Fapp%2Foverride-chat"
  );

  await client.ingestCapture("[FILE:chatx/lib/A.js]\nexport const A = 1;\n[/FILE:chatx/lib/A.js]", {
    sprintId: null,
  });
  assert.equal("sprint_id" in calls[10].body, false);

  await client.countTokens("sample turn");
  assert.equal(calls[11].url, "http://127.0.0.1:8766/count-tokens");
  assert.equal(calls[11].body.session_id, "gemx:88");
  assert.equal(calls[11].body.chat_scope, "/app/chat-live-2");

  const relayMsgs = [];
  const relayClient = new HodoBridgeClient({
    tabId: 42,
    chatScope: "/app/chat-42",
    runtimeMessenger: async (msg) => {
      relayMsgs.push(msg);
      return { ok: true, status: 200, data: { test_result: { ran: true, ok: true } } };
    },
  });
  await relayClient.runTests({ projects: ["tasks", "core", "chatx"], sprintId: "sp-2cr" });
  assert.equal(relayMsgs.length, 1);
  assert.equal(relayMsgs[0].timeoutMs, GemxConfig.BRIDGE.WORKSPACE_TEST_TIMEOUT_MS);
  assert.equal(relayMsgs[0].timeoutMs, 300000);
  assert.equal(relayMsgs[0].body.session_id, "gemx:42");
  assert.equal(relayMsgs[0].body.tab_id, 42);
  assert.equal(relayMsgs[0].body.chat_scope, "/app/chat-42");
  assert.equal("changed_files" in relayMsgs[0].body, false);

  await relayClient.runTests({
    projects: ["tasks"],
    changedFiles: ["tasks/lib/python/mxy/tasks/RuntimeVersionInspector.py", "tasks/lib/python/mxy/tasks/RuntimeVersionInspector.py"],
    sprintId: "sp-2e1b",
  });
  assert.deepEqual(relayMsgs[1].body.changed_files, [
    "tasks/lib/python/mxy/tasks/RuntimeVersionInspector.py",
  ]);

  await relayClient.runTests({
    allProjects: true,
    changedFiles: ["tasks/lib/python/mxy/tasks/RuntimeVersionInspector.py"],
  });
  assert.equal("changed_files" in relayMsgs[2].body, false);
});

test("test_batchPreflight_forwardsProvenance", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    tabId: 19,
    chatScope: "/app/chat-preflight",
    fetchFn: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return {
          ok: true, status: 200, async json() { return { ok: true, elapsed_ms: 4.2,
          files: [{ rel_path: "chatx/lib/javascript/mxy/chatx/HodoBridgeClient.js", mode: "PATCH" }],
          impacted_tests: ["chatx/tests/javascript/mxy/chatx/TestHodoBridgeClient.js"],
          contract_markdown: "### PRE-BATCH MECHANICAL CONTRACT", }; }
      };
    },
  });

  const resObj = await client.batchPreflight({
    batchId: "B3",
    gear: "HIGH",
    expectedFiles: ["chatx/lib/javascript/mxy/chatx/HodoBridgeClient.js"],
    targetProjects: ["chatx", "tasks"],
  });
  assert.equal(resObj.ok, true);
  assert.equal(seen[0].url, "http://127.0.0.1:8766/batch-preflight");
  assert.deepEqual(seen[0].body, {
    files: ["chatx/lib/javascript/mxy/chatx/HodoBridgeClient.js"],
    batch_id: "B3",
    gear: "HIGH",
    target_projects: ["chatx", "tasks"],
    session_id: "gemx:19",
    tab_id: 19,
    chat_scope: "/app/chat-preflight",
  });

  const resArr = await client.batchPreflight(["tasks/lib/python/mxy/tasks/NewMod.py"]);
  assert.equal(resArr.ok, true);
  assert.deepEqual(seen[1].body.files, ["tasks/lib/python/mxy/tasks/NewMod.py"]);
  assert.equal(seen[1].body.session_id, "gemx:19");
});

test("test_composerQueue_and_execQueue", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    tabId: 31,
    chatScope: "/app/chat-31",
    fetchFn: async (url, init) => {
      seen.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      return {
        ok: true, status: 200,
        async json() { return { ok: true, item: { item_id: "cmp-0001", selector: "#1" } }; },
      };
    },
  });

  const cRes = await client.composerQueue({
    action: "receipt", itemId: "cmp-0001", ok: true, sent: true, focused: false,
    lastFocusedTabId: 31, openTabs: [{ tab_id: 31, chat_scope: "/app/chat-31" }],
  });
  assert.equal(cRes.ok, true);
  assert.equal(seen[0].url, "http://127.0.0.1:8766/composer-queue");
  assert.deepEqual([seen[0].body.action, seen[0].body.item_id, seen[0].body.sent, seen[0].body.focused, seen[0].body.last_focused_tab_id], ["receipt", "cmp-0001", true, false, 31]);

  const eRes = await client.execQueue({
    action: "run", selector: "#1", cwd: "gemx", mode: "stage", focusBrowser: false, stageOutput: true,
  });
  assert.equal(eRes.ok, true);
  assert.equal(seen[1].url, "http://127.0.0.1:8766/exec-queue");
  assert.deepEqual([seen[1].body.action, seen[1].body.selector, seen[1].body.cwd, seen[1].body.focus_browser, seen[1].body.chat_scope], ["run", "#1", "gemx", false, "/app/chat-31"]);

  const eaRes = await client.emailRequest("GET", "/email-accounts");
  assert.equal(eaRes.ok, true);
  assert.deepEqual([seen[2].url, seen[2].method, seen[2].body], ["http://127.0.0.1:8766/email-accounts", "GET", null]);

  const erRes = await client.emailRequest("POST", "/email-read", { query: "from:alice@example.com" });
  assert.equal(erRes.ok, true);
  assert.deepEqual([seen[3].url, seen[3].method, seen[3].body.query, seen[3].body.session_id, seen[3].body.tab_id, seen[3].body.chat_scope], ["http://127.0.0.1:8766/email-read", "POST", "from:alice@example.com", "gemx:31", 31, "/app/chat-31"]);
});

test("test_openInEmacs_forwardsPathLineAndScope", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    tabId: 52,
    chatScope: "/app/chat-52",
    fetchFn: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return {
          ok: true, status: 200,
          async json() { return { ok: true, rel_path: "tasks/data/.quarantine/gemx_52/ERRORS.txt", line: 14 }; }
      };
    },
  });

  const r1 = await client.openInEmacs({ relPath: "tasks/data/.quarantine/gemx_52/ERRORS.txt", line: 14 });
  assert.equal(r1.ok, true);
  assert.equal(seen[0].url, "http://127.0.0.1:8766/open-in-emacs");
  assert.deepEqual(seen[0].body, {
    rel_path: "tasks/data/.quarantine/gemx_52/ERRORS.txt",
    line: 14, session_id: "gemx:52", tab_id: 52, chat_scope: "/app/chat-52",
  });

  const r2 = await client.openInEmacs("tasks/data/.quarantine/ERRORS.txt");
  assert.equal(r2.ok, true);
  assert.equal(seen[1].body.rel_path, "tasks/data/.quarantine/ERRORS.txt");
  assert.equal(seen[1].body.tab_id, 52);
});

test("test_readFiles_and_runProbe_turnProvenance", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    tabId: 64,
    chatScope: "/app/chat-64",
    fetchFn: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, packed: true };
        },
      };
    },
  });

  await client.readFiles({
    files: ["AGENTS.md"],
    turnNumber: 4,
  });
  assert.equal(seen[0].url, "http://127.0.0.1:8766/read-files");
  assert.deepEqual(seen[0].body, {
    files: ["AGENTS.md"],
    turn_number: 4,
    session_id: "gemx:64",
    tab_id: 64,
    chat_scope: "/app/chat-64",
  });

  await client.readFiles(["Makefile"], { turnNumber: 7, chatScope: "/app/override-7" });
  assert.deepEqual(seen[1].body, {
    files: ["Makefile"],
    turn_number: 7,
    session_id: "gemx:64",
    tab_id: 64,
    chat_scope: "/app/override-7",
  });

  await client.runProbe("[PROBE]\ncmd: pwd\n[/PROBE]", {
    gearTag: "[MED]",
    probeRound: 1,
    maxRounds: 2,
    turnNumber: 5,
  });
  assert.equal(seen[2].url, "http://127.0.0.1:8766/probe");
  assert.equal(seen[2].body.turn_number, 5);
  assert.equal(seen[2].body.probe_round, 1);
  assert.equal(seen[2].body.session_id, "gemx:64");
  assert.equal(seen[2].body.tab_id, 64);
  assert.equal(seen[2].body.chat_scope, "/app/chat-64");
});

test("test_runProbe_forwardsReadsTurnAndSession", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    fetchFn: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, coalesced_read: true, packed: true };
        },
      };
    },
  });
  client.setSessionContext({ tabId: 77, chatScope: "/app/chat-77" });

  await client.runProbe("[PROBE]\ncmd: git status -sb\n[/PROBE]", {
    readFiles: ["AGENTS.md", "AGENTS.md", "  chatx/bin/check_chatx.js#main  ", ""],
    turnNumber: 0,
    probeRound: 1,
    maxRounds: 1,
  });
  assert.equal(seen[0].url, "http://127.0.0.1:8766/probe");
  assert.deepEqual(seen[0].body.read_files, [
    "AGENTS.md",
    "chatx/bin/check_chatx.js#main",
  ]);
  assert.equal(seen[0].body.turn_number, 1, "turn_number <= 0 must clamp to >= 1");
  assert.equal(seen[0].body.session_id, "gemx:77");
  assert.equal(seen[0].body.tab_id, 77);
  assert.equal(seen[0].body.chat_scope, "/app/chat-77");

  await client.runProbe("[PROBE]\ncmd: pwd\n[/PROBE]", {
    read_files: ["tasks/Makefile"],
    turn_number: 4,
    chatScope: "/app/chat-override",
  });
  assert.deepEqual(seen[1].body.read_files, ["tasks/Makefile"]);
  assert.equal(seen[1].body.turn_number, 4);
  assert.equal(seen[1].body.chat_scope, "/app/chat-override");
});

test("test_getCapabilities_fetchesAndCaches", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766/",
    fetchFn: async (url, init) => {
      seen.push({ url, method: init.method });
      return {
        ok: true, status: 200,
        async json() {
          return { ok: true, service: "gemclaw-bridge", platform: { os_family: "windows", sandbox_mode: "windows-ast-ro" }, siblings: { qs: { installed: false } } };
        },
      };
    },
  });
  const capRes = await client.getCapabilities();
  assert.equal(capRes.ok, true);
  assert.equal(seen[0].url, "http://127.0.0.1:8766/capabilities");
  assert.equal(seen[0].method, "GET");
  assert.equal(client.lastCapabilitiesData.platform.os_family, "windows");
  assert.equal(client.lastCapabilitiesData.siblings.qs.installed, false);
});

test("test_fetchRawFile_boundFetchAndRelay", async () => {
  const sampleBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0xff, 0x80]);
  function strictGlobalFetch(url, init) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    if (url.includes(".exec_auth_token")) {
      return Promise.resolve({
        ok: false, status: 403,
        async json() { return { ok: false, error: "Access to .exec_auth_token is forbidden." }; },
      });
    }
    assert.equal(init.headers["X-WMC-Hodo-Client"], "gemx-v1");
    return Promise.resolve({
      ok: true, status: 200,
      headers: { get: (k) => (k.toLowerCase() === "content-type" ? "audio/mp4" : null) },
      async arrayBuffer() { return sampleBytes.buffer.slice(sampleBytes.byteOffset, sampleBytes.byteOffset + sampleBytes.byteLength); },
    });
  }

  const directClient = new HodoBridgeClient({ baseUrl: "http://127.0.0.1:8766", fetchFn: strictGlobalFetch });
  const rawRes = await directClient.fetchRawFile("audio/data/chunk_01.m4a");
  assert.equal(rawRes.ok, true);
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.mimeType, "audio/mp4");
  assert.equal(rawRes.sizeBytes, sampleBytes.byteLength);
  assert.deepEqual(rawRes.bytes, sampleBytes);
  assert.equal(rawRes.base64, Buffer.from(sampleBytes).toString("base64"));

  const blockedRes = await directClient.fetchRawFile("tasks/data/.exec_auth_token");
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, 403);
  assert.match(blockedRes.error, /exec_auth_token/);

  const relayPayloads = [];
  const relayClient = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    runtimeMessenger: async (msg) => {
      relayPayloads.push(msg);
      return { ok: true, status: 200, mimeType: "application/pdf", sizeBytes: 5, base64: Buffer.from("%PDF-").toString("base64") };
    },
  });
  const relayed = await relayClient.fetchRawFile("/raw-file?rel_path=hcip/data/spec.pdf");
  assert.equal(relayed.ok, true);
  assert.equal(relayPayloads.length, 1);
  assert.equal(relayPayloads[0].route, "/raw-file?rel_path=hcip/data/spec.pdf");
  assert.equal(relayPayloads[0].responseType, "binary");
  assert.equal(relayed.mimeType, "application/pdf");
  assert.deepEqual(relayed.bytes, new Uint8Array(Buffer.from("%PDF-")));
});

test("test_performHttpRequest_timeout", async () => {
  assert.equal(GemxConfig.BRIDGE.INGEST_TIMEOUT_MS, 300000);
  assert.equal(GemxConfig.BRIDGE.WORKSPACE_TEST_TIMEOUT_MS, 300000);
  const relayed = [];
  const relayClient = new HodoBridgeClient({
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, status: 200, data: { ok: true } }; },
  });
  await relayClient.ingestCapture("[TODO]\n- [ ] x\n[/TODO]");
  await relayClient.runTests({ projects: ["tasks"] });
  await relayClient.execQueue({ action: "run", selector: 1 });
  assert.deepEqual(relayed.map((m) => [m.route, m.timeoutMs]), [
    ["/ingest", 300000], ["/run-tests", 300000], ["/exec-queue", 300000],
  ]);

  const origSet = globalThis.setTimeout, origClear = globalThis.clearTimeout;
  const delays = [], cleared = [], sleeps = [];
  let fired = null, abortReason = null;
  globalThis.setTimeout = (fn, ms) => { delays.push(ms); fired = fn; return 77; };
  globalThis.clearTimeout = (id) => { cleared.push(id); };
  try {
    const res = await HodoBridgeClient.performHttpRequest({
      method: "POST", route: "/run-tests", body: { projects: ["tasks"] },
      timeoutMs: GemxConfig.BRIDGE.WORKSPACE_TEST_TIMEOUT_MS,
      sleepFn: async (ms) => { sleeps.push(ms); },
      fetchFn: async (_url, init) => { fired(); abortReason = init.signal.reason; throw abortReason; },
    });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    assert.deepEqual(delays, [300000]);
    assert.deepEqual(cleared, [77]);
    assert.deepEqual(sleeps, []);
    assert.ok(abortReason instanceof Error);
    assert.equal(abortReason.name, "TimeoutError");
    assert.match(abortReason.message, /TimeoutError: POST \/run-tests timed out after 300000ms/);
    assert.equal(res.error, abortReason.message);
  } finally {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
  }
});

test("test_performHttpRequest_retriesAndSkipOo", async () => {
  const sleeps = [], counts = new Map(), bodies = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    sleepFn: async (ms) => { sleeps.push(ms); },
    fetchFn: async (url, init) => {
      const path = new URL(url).pathname;
      const n = (counts.get(path) || 0) + 1;
      counts.set(path, n);
      if (init?.body) bodies.push({ path, body: JSON.parse(init.body) });
      if ((path === "/run-tests" && n <= 3) || (path !== "/run-tests" && n === 1)) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, async json() { return { ok: true, test_result: { ok: true } }; } };
    },
  });
  for (const fn of [
    () => client.getStatus(), () => client.ping(), () => client.getLastTestOutput(),
    () => client.batchPreflight(["AGENTS.md"]), () => client.packFiles({ files: ["AGENTS.md"] }),
    () => client.readFiles(["AGENTS.md"]), () => client.reconcileSprint({ sprintId: "sp-1" }),
    () => client.sprintLedger({ op: "get", sprintId: "sp-1" }),
  ]) {
    sleeps.length = 0;
    assert.equal((await fn()).ok, true);
    assert.deepEqual(sleeps, [350]);
  }
  sleeps.length = 0;
  const rtRes = await client.runTests({ projects: ["tasks"], skipOoGranularity: true });
  assert.equal(rtRes.ok, true);
  assert.equal(counts.get("/run-tests"), 4);
  assert.deepEqual(sleeps, [350, 800, 1600]);
  assert.equal(bodies.filter((b) => b.path === "/run-tests")[0].body.skip_oo_granularity, true);
  sleeps.length = 0;
  assert.equal((await client.ingestCapture("[TODO]\n- [ ] x\n[/TODO]")).ok, false);
  assert.equal((await client.applyQuarantine()).ok, false);
  assert.equal(counts.get("/ingest"), 1);
  assert.equal(counts.get("/apply-quarantine"), 1);
  assert.deepEqual(sleeps, []);
  const invRes = await HodoBridgeClient.performHttpRequest({
    route: "/ping", sleepFn: async (ms) => { sleeps.push(ms); },
    fetchFn: async () => { throw new Error("Extension context invalidated."); },
  });
  assert.equal(invRes.invalidated, true);
  assert.deepEqual(sleeps, []);
});

test("test_illegalInvocation_normalizedWithoutThrow", async () => {
  const fmt = HodoBridgeClient.formatRuntimeError(new TypeError("Illegal invocation"));
  assert.equal(fmt.illegalInvocation, true);
  assert.equal(fmt.invalidated, false);
  assert.match(fmt.message, /Illegal invocation/i);
  const sleeps = [];
  const httpRes = await HodoBridgeClient.performHttpRequest({
    route: "/status", sleepFn: async (ms) => { sleeps.push(ms); },
    fetchFn: async () => { throw new TypeError("Illegal invocation"); },
  });
  assert.equal(httpRes.ok, false);
  assert.equal(httpRes.offline, false);
  assert.equal(httpRes.illegalInvocation, true);
  assert.deepEqual(sleeps, []);
  const throwRelay = new HodoBridgeClient({
    runtimeMessenger: async function () {
      if (this instanceof HodoBridgeClient) throw new TypeError("Leaked client receiver");
      throw new TypeError("Illegal invocation");
    },
  });
  throwRelay.lastStatusData = { active_version: 12 };
  const relayErr = await throwRelay.getStatus();
  assert.equal(relayErr.ok, false);
  assert.equal(relayErr.illegalInvocation, true);
  assert.equal(relayErr.offline, false);
  assert.deepEqual(throwRelay.lastStatusData, { active_version: 12 });
  const objRelay = new HodoBridgeClient({
    runtimeMessenger: async () => ({ ok: false, status: 0, error: "TypeError: Illegal invocation" }),
  });
  const objRes = await objRelay.ping();
  assert.equal(objRes.ok, false);
  assert.equal(objRes.illegalInvocation, true);
});

test("test_ingestCapture_quarantineOpts", async () => {
  const seen = [];
  const client = new HodoBridgeClient({
    baseUrl: "http://127.0.0.1:8766",
    tabId: 705,
    chatScope: "/app/chat705",
    fetchFn: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });

  await client.ingestCapture("[FILE:a.py]\nx = 1\n[/FILE:a.py]");
  assert.equal("merge_quarantine" in seen[0].body, false);
  assert.equal("quarantine_id" in seen[0].body, false);
  assert.equal("turn_number" in seen[0].body, false);

  await client.ingestCapture("[FILE:a.py]\nx = 1\n[/FILE:a.py]", { mergeQuarantine: false });
  assert.equal(seen[1].body.merge_quarantine, false);

  await client.ingestCapture("[FILE:a.py]\nx = 1\n[/FILE:a.py]", {
    mergeQuarantine: true,
    quarantineId: "gemx_705_t9_abcdef",
    turnNumber: 11,
  });
  assert.equal(seen[2].body.merge_quarantine, true);
  assert.equal(seen[2].body.quarantine_id, "gemx_705_t9_abcdef");
  assert.equal(seen[2].body.turn_number, 11);

  await client.ingestCapture("[FILE:a.py]\nx = 1\n[/FILE:a.py]", {
    merge_quarantine: false,
    quarantine_id: "gemx_705_t21_123456",
    turn_number: "22",
  });
  assert.equal(seen[3].body.merge_quarantine, false);
  assert.equal(seen[3].body.quarantine_id, "gemx_705_t21_123456");
  assert.equal(seen[3].body.turn_number, 22);

  await client.applyQuarantine({ quarantineId: "gemx_705_t9_abcdef", turnNumber: 11 });
  assert.equal(seen[4].url, "http://127.0.0.1:8766/apply-quarantine");
  assert.equal(seen[4].body.quarantine_id, "gemx_705_t9_abcdef");
  assert.equal(seen[4].body.turn_number, 11);

  await client.applyQuarantine();
  assert.equal("quarantine_id" in seen[5].body, false);
  assert.equal("turn_number" in seen[5].body, false);
});
