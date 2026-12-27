import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";
import { SprintCorpusWaveHydrator } from "../../../../lib/javascript/mxy/chatx/SprintCorpusWaveHydrator.js";

function sampleCorpusManifest() {
  return {
    sprint_id: "AX-WAVE-01",
    title: "AudioX Transcription Wave 01",
    kind: "corpus",
    post_batch_hook: "audiox_chunk_tx",
    target_projects: ["audio"],
    context_files: [
      "AGENTS.md",
      "config/prompts/profiles/gemini_web.md",
      "audio/data/m1/brief.md",
    ],
    batches: [
      {
        id: "b1-p01",
        title: "Transcribe Part 01",
        gear: "HIGH",
        expected_files: ["audio/data/m1/part01.md"],
        input_files: ["audio/data/m1/part01.m4a"],
        prompt: "Transcribe attached part01.m4a verbatim.",
      },
      {
        id: "b2-p02",
        title: "Transcribe Part 02",
        gear: "MED",
        expected_files: ["audio/data/m1/part02.md"],
        input_files: [
          {
            name: "part02.m4a",
            path: "audio/data/m1/part02.m4a",
            raw_file_path: "/raw-file?rel_path=audio/data/m1/part02.m4a",
            mime_type: "audio/mp4",
          },
        ],
        prompt: "Transcribe attached part02.m4a verbatim.",
      },
    ],
  };
}

test("test_detectPreSeededManifest_rawAndNorm", () => {
  const b5 = "\x60".repeat(5);
  const manifest = sampleCorpusManifest();
  const fenced = `[HIGH]\n${b5}text\n[SPRINT]\n${JSON.stringify(manifest)}\n[/SPRINT]\n${b5}`;
  assert.ok(SprintCorpusWaveHydrator.extractStandaloneSprintJson(fenced));
  assert.equal(
    SprintCorpusWaveHydrator.extractStandaloneSprintJson(`Notes\n[SPRINT]\n{}\n[/SPRINT]`),
    null
  );

  const detRaw = SprintCorpusWaveHydrator.detectPreSeededManifest({ prompt: fenced, file_specs: [] });
  assert.equal(detRaw.isPreSeeded, true);
  assert.equal(detRaw.preNormalized, false);
  assert.equal(detRaw.manifest.sprint_id, "AX-WAVE-01");
  assert.equal(detRaw.manifest.max_discovery_turns, 0);

  const detNorm = SprintCorpusWaveHydrator.detectPreSeededManifest({
    is_preseeded_sprint: true,
    sprint_manifest: manifest,
    seed_sprint_state: { plan: { sprint_id: "AX-WAVE-01" } },
  });
  assert.equal(detNorm.isPreSeeded, true);
  assert.equal(detNorm.preNormalized, true);

  const nonZero = { ...manifest, kind: "impl", max_discovery_turns: 1 };
  const detImpl = SprintCorpusWaveHydrator.detectPreSeededManifest(
    `[SPRINT]\n${JSON.stringify(nonZero)}\n[/SPRINT]`
  );
  assert.equal(detImpl.isPreSeeded, false);
});

test("test_hydrateBatchInputSpecs_rawM4aAndPack", async () => {
  const m4aBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  const packCalls = [];
  const rawRoutes = [];
  const bridge = {
    async packFiles(opts) {
      packCalls.push(opts);
      return {
        ok: true,
        data: {
          file_specs: [
            {
              name: opts.packName,
              encoding: "utf-8",
              content: "# METACLAW PACK\n",
              manifest_files: opts.files.map((rel) => ({ rel_path: rel, sha256_12: "a1b2c3d4e5f6" })),
            },
          ],
        },
      };
    },
    async fetchRawFile(route) {
      rawRoutes.push(route);
      return { ok: true, status: 200, mimeType: "audio/mp4", sizeBytes: m4aBytes.byteLength, bytes: m4aBytes };
    },
  };

  const manifest = sampleCorpusManifest();
  manifest.batches[1].input_files[0].size_bytes = 7300000;
  manifest.batches[1].input_files[0].duration_sec = 915;
  const b2Res = await SprintCorpusWaveHydrator.hydrateBatchInputSpecs(manifest.batches[1], {
    sprintId: manifest.sprint_id,
    bridge,
    packSharedFiles: [],
  });
  assert.equal(b2Res.ok, true);
  assert.equal(packCalls.length, 0, "Batch 2 must not re-pack Turn-1 shared context_files");
  assert.deepEqual(rawRoutes, [], "Slim IPC descriptors must not eagerly fetch raw bytes");
  assert.equal(b2Res.fileSpecs.length, 1);

  const serialized = JSON.parse(JSON.stringify(b2Res.fileSpecs[0]));
  assert.equal(serialized.is_binary, true);
  assert.equal(serialized.raw_url, "/raw-file?rel_path=audio/data/m1/part02.m4a");
  assert.equal(serialized.size_bytes, 7300000);
  assert.equal(serialized.duration_sec, 915);
  assert.equal("content" in serialized, false, "Slim IPC descriptor must not embed base64 content");
  assert.equal("base64" in serialized, false, "Slim IPC descriptor must not embed base64");
  assert.equal("blob" in serialized, false, "MV3 JSON serialization must not emit blob:{}");
  assert.equal("file" in serialized, false, "MV3 JSON serialization must not emit file:{}");
});

test("test_prepareRelayQueueItem_waveAndPlain", async () => {
  const b5 = "\x60".repeat(5);
  const audio1 = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const packedRequests = [];
  const rawFetches = [];
  const bridge = {
    async packFiles(opts) {
      packedRequests.push(opts);
      return {
        ok: true,
        data: { file_specs: [{ name: opts.packName, encoding: "utf-8", content: "# Shared Brief\n" }] },
      };
    },
    async fetchRawFile(route) {
      rawFetches.push(route);
      return { ok: true, status: 200, mimeType: "audio/mp4", sizeBytes: audio1.byteLength, bytes: audio1 };
    },
  };

  const manifest = sampleCorpusManifest();
  const rawItem = {
    prompt: `${b5}text\n[SPRINT]\n${JSON.stringify(manifest)}\n[/SPRINT]\n${b5}`,
    mode: "send",
    should_send: true,
    target: "new",
    file_specs: [],
  };
  const preparedRaw = await SprintCorpusWaveHydrator.prepareRelayQueueItem(rawItem, bridge);
  assert.equal(preparedRaw.isPreSeededSprint, true);
  assert.equal(preparedRaw.gear, "HIGH");
  assert.equal(preparedRaw.shouldSend, true);
  assert.equal(preparedRaw.spawnMode, "same_window_tab");
  assert.equal(preparedRaw.prompt, "[HIGH]\nTranscribe attached part01.m4a verbatim.");
  assert.equal(packedRequests.length, 1);
  assert.deepEqual(packedRequests[0].files, manifest.context_files);
  assert.deepEqual(rawFetches, []);
  assert.equal(preparedRaw.fileSpecs.length, 2);
  assert.equal(preparedRaw.fileSpecs[1].raw_url, "/raw-file?rel_path=audio/data/m1/part01.m4a");
  assert.equal("content" in preparedRaw.fileSpecs[1], false);
  assert.equal(preparedRaw.seedSprintState.plan.currentBatchIndex, 0);
  assert.equal(preparedRaw.seedSprintState.plan.batches.length, 2);
  assert.equal("content" in preparedRaw.seedSprintState.handoffFileSpecs[1], false);
  assert.equal(
    preparedRaw.seedSprintState.handoffFileSpecs[1].raw_url,
    "/raw-file?rel_path=audio/data/m1/part01.m4a"
  );

  packedRequests.length = 0;
  rawFetches.length = 0;
  const preNormItem = {
    is_preseeded_sprint: true,
    sprint_manifest: manifest,
    seed_sprint_state: { plan: { sprint_id: "AX-WAVE-01" } },
    gear: "HIGH",
    mode: "send",
    should_send: true,
    pack_name: "AX_b1.txt",
    prompt: "[HIGH]\nTranscribe attached part01.m4a verbatim.",
    file_specs: [
      { name: "AX_b1.txt", encoding: "utf-8", content: "# Prepacked\n" },
      {
        name: "part01.m4a",
        rel_path: "audio/data/m1/part01.m4a",
        mime_type: "audio/mp4",
        is_binary: true,
        size_bytes: 7300000,
        duration_sec: 1800,
        bytes: audio1,
        encoding: "base64",
        content: "AQIDBAUG",
        raw_url: "/raw-file?rel_path=audio/data/m1/part01.m4a",
      },
    ],
  };
  const preparedNorm = await SprintCorpusWaveHydrator.prepareRelayQueueItem(preNormItem, bridge);
  assert.equal(preparedNorm.isPreSeededSprint, true);
  assert.equal(preparedNorm.spawnMode, "same_window_tab");
  assert.equal(packedRequests.length, 0, "Server-packed text spec must not re-pack");
  assert.equal(rawFetches.length, 0);
  assert.equal(preparedNorm.fileSpecs[1].is_binary, true);
  assert.equal(preparedNorm.fileSpecs[1].duration_sec, 1800);
  assert.equal(preparedNorm.fileSpecs[1].bytes instanceof Uint8Array, false);
  assert.equal("content" in preparedNorm.fileSpecs[1], false);

  const plainOut = await SprintCorpusWaveHydrator.prepareRelayQueueItem(
    { prompt: "[MED]\nRegular prompt", gear: "MED", mode: "stage", file_specs: [] },
    bridge
  );
  assert.equal(plainOut.isPreSeededSprint, false);
  assert.equal(plainOut.seedSprintState, null);
});

test("test_jsdocAndServiceWorkerStaticImports", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const modPath = path.resolve(here, "../../../../lib/javascript/mxy/chatx/SprintCorpusWaveHydrator.js");
  const src = fs.readFileSync(modPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(src, "SprintCorpusWaveHydrator.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(src, "SprintCorpusWaveHydrator.js")[violKey],
    []
  );
});

test("test_prunePriorBatchInputSpecs_andPending", () => {
  const manifest = sampleCorpusManifest();
  const specs = [
    { name: "brief_pack.txt", packed: true, is_binary: false },
    { name: "part01.m4a", rel_path: "audio/data/m1/part01.m4a", is_binary: true },
    { name: "part02.m4a", rel_path: "audio/data/m1/part02.m4a", is_binary: true },
  ];
  const prunedForB2 = SprintCorpusWaveHydrator.prunePriorBatchInputSpecs(
    manifest,
    manifest.batches[1],
    specs
  );
  assert.deepEqual(
    prunedForB2.map((s) => s.name),
    ["brief_pack.txt", "part02.m4a"]
  );

  const pendingB1 = SprintCorpusWaveHydrator.filterPendingBatchInputs(manifest.batches[0], {
    attachedLow: new Set(["audio/data/m1/part01.m4a"]),
    mergedSpecs: [],
  });
  assert.deepEqual(pendingB1, []);

  const pendingB2 = SprintCorpusWaveHydrator.filterPendingBatchInputs(manifest.batches[1], {
    attachedLow: new Set(["audio/data/m1/part01.m4a"]),
    mergedSpecs: [{ name: "brief_pack.txt", packed: true }],
    rawLedger: { kvFiles: [{ name: "unrelated.m4a", status: "ACTIVE" }] },
  });
  assert.equal(pendingB2.length, 1);
  assert.equal(pendingB2[0].name, "part02.m4a");
});
