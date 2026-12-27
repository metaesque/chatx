import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BackgroundMediaHydrator } from "../../../../lib/javascript/mxy/chatx/BackgroundMediaHydrator.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { SprintTabKeepAwake } from "../../../../lib/javascript/mxy/chatx/SprintTabKeepAwake.js";
import {
  SprintHeartbeatRegistry,
  executeAttachWorkflowRequest,
  executeSprintHandoffRequest,
  executeStageAndSendRequest,
  installBackgroundListeners,
} from "../../../../ext/background.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

function makeBgHarness(audioBytes) {
  const events = { stagePayloads: [], sendPayloads: [], tabMsgs: [], fetches: [] };
  const listeners = [];
  const bridge = {
    async getStatus() {
      return { ok: true, projects_root: "/ws/projects" };
    },
    async fetchRawFile(route) {
      events.fetches.push(route);
      return { ok: true, status: 200, mimeType: "audio/mp4", sizeBytes: audioBytes.byteLength, bytes: audioBytes };
    },
  };
  const chromeApi = {
    runtime: { id: "gemx-bg-test", lastError: null, onMessage: { addListener: (fn) => listeners.push(fn) } },
    debugger: {
      async attach() {},
      async sendCommand() { return {}; },
      async detach() {},
      onEvent: { addListener() {} },
      onDetach: { addListener() {} },
    },
    tabs: {
      async create({ url }) { return { id: 910, status: "complete", url }; },
      async get(id) { return { id, status: "complete", url: "https://gemini.google.com/app" }; },
      sendMessage(_tabId, payload, cb) {
        events.tabMsgs.push(payload);
        if (typeof cb === "function") cb({ ok: true });
        return Promise.resolve({ ok: true });
      },
      onRemoved: { addListener() {} },
    },
    scripting: {
      async executeScript({ func, args }) {
        const src = String(func);
        if (src.includes("installMainWorld")) return [{ result: "1.5.0" }];
        if (src.includes("extractVerifiedAccountIdentity")) {
          return [{ result: { ok: true, identity: { verified: true, conflict: false, email: "wade@hq.example.com" } } }];
        }
        if (src.includes("Timed out waiting for Gemini")) return [{ result: { ok: true } }];
        if (src.includes("ensureThinkingLevelOnly")) {
          return [{ result: { verified: true, statusCode: "VERIFIED", pageState: "IDLE" } }];
        }
        if (src.includes("captureTurnBaseline")) {
          return [{ result: { userCount: 0, modelCount: 0, lastTurnFp: { count: 0, tail: "" }, ts: 1 } }];
        }
        if (src.includes("attachAndPopulateOrSendInMainWorld") || src.includes("injectPromptAndSend")) {
          events.stagePayloads.push(args[0]);
          return [{ result: { ok: true, stagedCount: (args[0]?.fileSpecs || []).length, sent: false } }];
        }
        if (src.includes("triggerCurrentPromptSend")) {
          events.sendPayloads.push(args[0]);
          return [{ result: { ok: true, sent: true } }];
        }
        return [{ result: { ok: true } }];
      },
    },
  };
  return { events, listeners, bridge, chromeApi };
}

test("test_isSafeRelPath_guards", () => {
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("audio/data/clip01.m4a"), true);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("hcip/docs/plan.pdf"), true);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("../etc/passwd"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("audiox/../secret.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("/abs/path.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("~/home.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("audiox\\win.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("C:drive.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath("audiox/a\0b.m4a"), false);
  assert.equal(BackgroundMediaHydrator.isSafeRelPath(""), false);
});

test("test_extractRelPath_sources", () => {
  assert.equal(BackgroundMediaHydrator.extractRelPath({ rel_path: "audio/data/a.m4a" }), "audio/data/a.m4a");
  assert.equal(BackgroundMediaHydrator.extractRelPath({ relPath: "audio/data/b.m4a" }), "audio/data/b.m4a");
  assert.equal(
    BackgroundMediaHydrator.extractRelPath({ raw_url: "/raw-file?rel_path=audio%2Fdata%2Fpart%2001.m4a" }),
    "audio/data/part 01.m4a"
  );
});

test("test_resolveWorkspaceLocalPath_posix", () => {
  assert.equal(
    BackgroundMediaHydrator.resolveWorkspaceLocalPath("/Users/alice/projects/", "audio/data/clip.m4a"),
    "/Users/alice/projects/audio/data/clip.m4a"
  );
  assert.equal(
    BackgroundMediaHydrator.resolveWorkspaceLocalPath("C:\\Users\\wmh\\projects\\", "audio/data/clip.m4a"),
    "C:\\Users\\wmh\\projects\\audio\\data\\clip.m4a"
  );
  assert.equal(BackgroundMediaHydrator.resolveWorkspaceLocalPath("/Users/alice/projects", "../escape.m4a"), "");
});

test("test_stripNonSerializableFields_binary", () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const spec = {
    name: "clip.m4a",
    is_binary: true,
    bytes,
    blob: new Blob([bytes], { type: "audio/mp4" }),
    file: new File([bytes], "clip.m4a", { type: "audio/mp4" }),
    extraBuf: bytes.buffer,
    encoding: "base64",
    content: "AQIDBAU=",
  };
  const clean = BackgroundMediaHydrator.stripNonSerializableFields(spec);
  assert.equal("file" in clean, false);
  assert.equal("blob" in clean, false);
  assert.equal("extraBuf" in clean, false);
  assert.equal(clean.bytes, 5);
  assert.equal(clean.size_bytes, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(clean)), clean);
});

test("test_resolveProjectsRoot_cache", async () => {
  let now = 1000;
  let calls = 0;
  const bridge = {
    async getStatus() {
      calls += 1;
      return { ok: true, projects_root: "/workspace/projects" };
    },
  };
  assert.equal(await BackgroundMediaHydrator.resolveProjectsRoot(bridge, { nowFn: () => now }), "/workspace/projects");
  assert.equal(await BackgroundMediaHydrator.resolveProjectsRoot(bridge, { nowFn: () => now + 5000 }), "/workspace/projects");
  assert.equal(calls, 1);

  now += BackgroundMediaHydrator.STATUS_CACHE_TTL_MS + 100;
  assert.equal(await BackgroundMediaHydrator.resolveProjectsRoot(bridge, { nowFn: () => now }), "/workspace/projects");
  assert.equal(calls, 2);

  BackgroundMediaHydrator.clearProjectsRootCache(bridge);
  await BackgroundMediaHydrator.resolveProjectsRoot(bridge, { nowFn: () => now });
  assert.equal(calls, 3);
});

test("test_hydrateSingleSpec_base64", async () => {
  const bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
  const expectedB64 = Buffer.from(bytes).toString("base64");
  const fetched = [];
  const bridge = {
    async fetchRawFile(route, opts) {
      fetched.push({ route, opts });
      return { ok: true, status: 200, mimeType: "audio/mp4", sizeBytes: bytes.byteLength, duration_sec: 1800, bytes };
    },
  };
  const spec = {
    name: "wave1_part01.m4a",
    rel_path: "audio/data/wave1_part01.m4a",
    raw_url: "/raw-file?rel_path=audio/data/wave1_part01.m4a",
    is_binary: true,
  };
  const out = await BackgroundMediaHydrator.hydrateSingleSpec(spec, bridge, { projectsRoot: "/workspace/projects" });
  assert.equal(fetched.length, 1);
  assert.equal(out.encoding, "base64");
  assert.equal(out.content, expectedB64);
  assert.equal(out.mimeType, "audio/mp4");
  assert.equal(out.size_bytes, bytes.byteLength);
  assert.equal(out.duration_sec, 1800);
  assert.equal(out.localPath, "/workspace/projects/audio/data/wave1_part01.m4a");
  assert.equal("file" in out, false);
  assert.equal("blob" in out, false);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});

test("test_hydrateSingleSpec_large", async () => {
  let fetchCalls = 0;
  const bridge = {
    async fetchRawFile() {
      fetchCalls += 1;
      return { ok: true, mimeType: "audio/mp4", bytes: new Uint8Array(64) };
    },
  };
  const bigDeclared = {
    name: "huge.m4a",
    rel_path: "audio/data/huge.m4a",
    raw_url: "/raw-file?rel_path=audio/data/huge.m4a",
    size_bytes: BackgroundMediaHydrator.MAX_INLINE_BASE64_BYTES + 1024,
    is_binary: true,
  };
  const cdpOnly = await BackgroundMediaHydrator.hydrateSingleSpec(bigDeclared, bridge, { projectsRoot: "/workspace/projects" });
  assert.equal(fetchCalls, 0);
  assert.equal("content" in cdpOnly, false);
  assert.equal(cdpOnly.localPath, "/workspace/projects/audio/data/huge.m4a");

  await assert.rejects(
    () => BackgroundMediaHydrator.hydrateSingleSpec(bigDeclared, bridge, { projectsRoot: "" }),
    /exceeds 36 MiB inline limit/
  );
});

test("test_prepareStageSpecs_split", async () => {
  const payload = new Uint8Array([9, 8, 7, 6]);
  let statusCalls = 0;
  let fetchCalls = 0;
  const bridge = {
    async getStatus() {
      statusCalls += 1;
      return { ok: true, projects_root: "/ws/root" };
    },
    async fetchRawFile() {
      fetchCalls += 1;
      return { ok: true, mimeType: "audio/mp4", bytes: payload };
    },
  };
  const inlinePack = { name: "pack.txt", encoding: "utf-8", content: "hello" };
  const diskText = { name: "notes.md", rel_path: "chatx/docs/notes.md", encoding: "utf-8", content: "# Notes" };
  const fast = await BackgroundMediaHydrator.prepareStageSpecs([inlinePack, diskText], { bridgeClient: bridge });
  assert.equal(statusCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(fast.hydratedCount, 0);
  assert.equal(fast.slimSpecs[0].content, "hello");
  assert.equal("content" in fast.slimSpecs[1], false);
  assert.equal(fast.stageSpecs[1].content, "# Notes");

  const res = await BackgroundMediaHydrator.prepareStageSpecs(
    [
      inlinePack,
      diskText,
      { name: "clip.m4a", rel_path: "audio/data/clip.m4a", raw_url: "/raw-file?rel_path=audio/data/clip.m4a", is_binary: true },
    ],
    { bridgeClient: bridge }
  );
  assert.equal(statusCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(res.slimSpecs[0].content, "hello");
  assert.equal("content" in res.slimSpecs[1], false);
  assert.equal(res.stageSpecs[2].encoding, "base64");
  assert.equal(res.stageSpecs[2].localPath, "/ws/root/audio/data/clip.m4a");
  assert.equal("content" in res.slimSpecs[2], false);
});

test("test_flow_bgStagingHydration", async () => {
  const bytes = new Uint8Array([0x4d, 0x34, 0x41, 0x21]);
  const expectedB64 = Buffer.from(bytes).toString("base64");
  const audioSpec = {
    name: "meeting.m4a",
    rel_path: "hcip/data/meetings/meeting.m4a",
    raw_url: "/raw-file?rel_path=hcip/data/meetings/meeting.m4a",
    is_binary: true,
  };
  const { events, listeners, bridge, chromeApi } = makeBgHarness(bytes);
  const hb = new SprintHeartbeatRegistry({ sendToTabFn: async () => ({ ok: true }) });
  const keepAwake = new SprintTabKeepAwake({ chromeApi });
  const ctx = { heartbeatRegistry: hb, tabKeepAwake: keepAwake, bridgeClient: bridge };

  const s1 = await executeStageAndSendRequest(
    { gear: "MED", shouldSend: true, fileSpecs: [audioSpec], prompt: "[MED]\nTranscribe" },
    { tab: { id: 501, url: "https://gemini.google.com/app" } },
    chromeApi,
    ctx
  );
  assert.equal(s1.ok && s1.sent, true);
  assert.equal(events.stagePayloads[0].fileSpecs[0].encoding, "base64");
  assert.equal(events.stagePayloads[0].fileSpecs[0].content, expectedB64);
  assert.equal(events.stagePayloads[0].fileSpecs[0].localPath, "/ws/projects/hcip/data/meetings/meeting.m4a");
  assert.equal("content" in events.sendPayloads[0].fileSpecs[0], false);

  const s2 = await executeAttachWorkflowRequest(
    {
      target: "new", gear: "MED", shouldSend: true, startSprintDiscovery: true,
      seedDiscoveryState: { kind: "seed", seedManifest: { sprint_id: "SP-M4A", target_projects: ["chatx"] } },
      fileSpecs: [audioSpec], prompt: "[MED]\nAttach audio",
    },
    { tab: { id: 501, url: "https://gemini.google.com/app" } },
    chromeApi,
    ctx
  );
  assert.equal(s2.ok && s2.sent, true);
  assert.equal(events.stagePayloads[1].fileSpecs[0].content, expectedB64);
  const seedUpload = events.tabMsgs.find((m) => m.type === "GEMX_SEED_UPLOAD_RECORDS");
  const seedSprint = events.tabMsgs.find((m) => m.type === "GEMX_SEED_SPRINT_STATE");
  assert.equal("content" in seedUpload.fileSpecs[0], false);
  assert.equal("content" in seedSprint.seedSprintState.seedFileSpecs[0], false);
  assert.equal(seedSprint.seedSprintState.seedFileSpecs[0].raw_url, audioSpec.raw_url);

  const s3 = await executeSprintHandoffRequest(
    {
      gear: "MED", shouldSend: true,
      seedSprintState: { plan: { sprint_id: "SP-M4A-2", target_projects: ["chatx"] } },
      fileSpecs: [audioSpec], prompt: "[MED]\nHandoff audio",
    },
    { tab: { id: 501, url: "https://gemini.google.com/app" } },
    chromeApi,
    ctx
  );
  assert.equal(s3.ok && s3.sent, true);
  assert.equal(events.stagePayloads[2].fileSpecs[0].content, expectedB64);
  assert.equal("content" in events.sendPayloads[2].fileSpecs[0], false);
  const uploadMsgs = events.tabMsgs.filter((m) => m.type === "GEMX_SEED_UPLOAD_RECORDS");
  const seededMsgs = events.tabMsgs.filter((m) => m.type === "GEMX_SEED_SPRINT_STATE");
  assert.equal(uploadMsgs.length, 2);
  assert.equal("content" in uploadMsgs[1].fileSpecs[0], false);
  assert.equal(uploadMsgs[1].fileSpecs[0].rel_path, audioSpec.rel_path);
  assert.equal(uploadMsgs[1].fileSpecs[0].bytes, bytes.byteLength);
  assert.equal(seededMsgs.length, 2);
  assert.equal(JSON.stringify(seededMsgs[1].seedSprintState).includes(expectedB64), false);

  installBackgroundListeners(chromeApi, {
    heartbeatRegistry: hb,
    tabKeepAwake: keepAwake,
    bridgeClient: bridge,
    enableComposerRelay: false,
    enableQuotaMonitor: false,
  });
  const s4 = await new Promise((resolve) => {
    listeners[0](
      { type: GemxConfig.MSG.STAGE_FILES_IN_TAB, fileSpecs: [audioSpec], promptSnippet: "Stage" },
      { tab: { id: 501, url: "https://gemini.google.com/app" } },
      resolve
    );
  });
  assert.equal(s4.ok, true);
  assert.equal(events.stagePayloads[3].fileSpecs[0].encoding, "base64");
  assert.equal(events.stagePayloads[3].fileSpecs[0].content, expectedB64);
  assert.equal(events.stagePayloads[3].fileSpecs[0].localPath, "/ws/projects/hcip/data/meetings/meeting.m4a");
  assert.equal(events.fetches.length, 4);
  hb.dispose();
  await keepAwake.releaseAll();
});

test("test_prepareStageSpecs_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/BackgroundMediaHydrator.js"),
    "utf8"
  );
  assert.deepEqual(findJsDocViolationsInSource(src, "BackgroundMediaHydrator.js"), []);
});

test("test_isStrippedTextSpec_guards", () => {
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "p.txt", rel_path: "tasks/data/.packs/p.txt" }), true);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "p.txt", rel_path: "tasks/data/.packs/p.txt", content: "" }), true);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "p.txt", rawUrl: "/raw-file?rel_path=tasks/data/.packs/p.txt" }), true);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "p.txt", rel_path: "tasks/data/.packs/p.txt", content: "# ok" }), false);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "p.txt", rel_path: "tasks/data/.packs/p.txt", base64: "QQ==" }), false);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "clip.m4a", rel_path: "audio/data/clip.m4a" }), false);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "bin.dat", rel_path: "tasks/data/bin.dat", is_binary: true }), false);
  assert.equal(BackgroundMediaHydrator.isStrippedTextSpec({ name: "inline.txt", content: "" }), false);
});

test("test_hydrateSingleSpec_stripped", async () => {
  const utf8Body = "# METACLAW PACK\nUTF-8 arrow -> café ✓\n";
  const utf8Bytes = new TextEncoder().encode(utf8Body);
  const routes = [];
  const bridge = {
    async getStatus() { return { ok: true, projects_root: "/ws/root" }; },
    async fetchRawFile(route) {
      routes.push(route);
      if (route.includes("b64_pack.txt")) {
        return { ok: true, status: 200, mimeType: "text/plain", base64: Buffer.from(utf8Bytes).toString("base64") };
      }
      return { ok: true, status: 200, mimeType: "text/plain", sizeBytes: utf8Bytes.byteLength, bytes: utf8Bytes };
    },
  };
  const diskPack = { name: "read_t1.txt", safeName: "read_t1.txt", rel_path: "tasks/data/.packs/read_t1.txt", encoding: "utf-8", content: utf8Body };
  const pass1 = await BackgroundMediaHydrator.prepareStageSpecs([diskPack], { bridgeClient: bridge });
  assert.equal(pass1.hydratedCount, 0);
  assert.equal("content" in pass1.slimSpecs[0], false);

  const retryPass = await BackgroundMediaHydrator.prepareStageSpecs(pass1.slimSpecs, { bridgeClient: bridge });
  assert.deepEqual(routes, ["/raw-file?rel_path=tasks/data/.packs/read_t1.txt"]);
  assert.equal(retryPass.hydratedCount, 1);
  assert.equal(retryPass.stageSpecs[0].content, utf8Body);
  assert.equal(retryPass.stageSpecs[0].encoding, "utf-8");
  assert.equal(retryPass.stageSpecs[0].is_binary, false);
  assert.equal(retryPass.stageSpecs[0].bytes, utf8Bytes.byteLength);
  assert.equal(retryPass.stageSpecs[0].localPath, "/ws/root/tasks/data/.packs/read_t1.txt");
  assert.equal("content" in retryPass.slimSpecs[0], false);

  const rawUrlSpec = { name: "b64_pack.txt", rawUrl: "/raw-file?rel_path=tasks/data/.packs/b64_pack.txt" };
  const hydratedB64 = await BackgroundMediaHydrator.hydrateSingleSpec(rawUrlSpec, bridge, { projectsRoot: "/ws/root" });
  assert.equal(hydratedB64.content, utf8Body);
  assert.equal(hydratedB64.is_binary, false);
  await assert.rejects(() => BackgroundMediaHydrator.hydrateSingleSpec(rawUrlSpec, null), /text-pack hydration/);
});

test("test_hydrateRetryTextSpecs_utf8", async () => {
  const expected = "# DISK PACK BODY\nline two\n";
  const fetchedUrls = [];
  const viaBridge = await BackgroundMediaHydrator.hydrateRetryTextSpecs(
    [{ name: "seed.txt", rel_path: "tasks/data/.packs/seed.txt" }],
    { bridge: { async fetchRawFile() { return { ok: true, bytes: new TextEncoder().encode(expected) }; } } }
  );
  assert.equal(viaBridge[0].content, expected);

  const viaFetch = await BackgroundMediaHydrator.hydrateRetryTextSpecs(
    [{ name: "seed.txt", rel_path: "tasks/data/.packs/seed.txt", content: "" }],
    {
      bridgeBaseUrl: "http://127.0.0.1:8766",
      fetchFn: async (url) => { fetchedUrls.push(url); return { ok: true, async text() { return expected; } }; },
    }
  );
  assert.deepEqual(fetchedUrls, ["http://127.0.0.1:8766/raw-file?rel_path=tasks/data/.packs/seed.txt"]);
  assert.equal(viaFetch[0].content, expected);
  assert.equal(viaFetch[0].is_binary, false);
});
