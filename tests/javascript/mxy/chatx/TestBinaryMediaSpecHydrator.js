import test from "node:test";
import assert from "node:assert/strict";
import { BinaryMediaSpecHydrator } from "../../../../lib/javascript/mxy/chatx/BinaryMediaSpecHydrator.js";

test("test_bindHostCallable_preventsIllegalInvocation", async () => {
  const strictHost = {
    marker: "WindowHost",
    fetch(url) {
      if (this !== strictHost) throw new TypeError("Illegal invocation");
      return `fetched:${url}`;
    },
    requestAnimationFrame(cb) {
      if (this !== strictHost) throw new TypeError("Illegal invocation");
      cb(16.6);
      return 1;
    },
    clipboard: {
      writeText(txt) {
        if (this !== strictHost.clipboard) throw new TypeError("Illegal invocation");
        return Promise.resolve(`copied:${txt}`);
      },
    },
  };

  const detachedFetch = BinaryMediaSpecHydrator.bindHostCallable(strictHost.fetch, strictHost);
  const detachedRaf = BinaryMediaSpecHydrator.bindHostCallable(
    strictHost.requestAnimationFrame,
    strictHost
  );
  const detachedCopy = BinaryMediaSpecHydrator.bindHostCallable(
    strictHost.clipboard.writeText,
    strictHost.clipboard
  );

  assert.equal(detachedFetch("/raw-file?rel_path=a.m4a"), "fetched:/raw-file?rel_path=a.m4a");
  let frameTs = 0;
  detachedRaf((ts) => {
    frameTs = ts;
  });
  assert.equal(frameTs, 16.6);
  assert.equal(await detachedCopy("ok"), "copied:ok");
});

test("test_bytesToBase64_and_hydrateFileSpecs", async () => {
  const largeBytes = new Uint8Array(90005);
  for (let i = 0; i < largeBytes.length; i++) {
    largeBytes[i] = (i * 31 + 7) & 0xff;
  }
  const encoded = BinaryMediaSpecHydrator.bytesToBase64(largeBytes);
  assert.equal(encoded.slice(0, -2).includes("="), false, "No mid-stream base64 padding");
  assert.equal(encoded, Buffer.from(largeBytes).toString("base64"));
  const roundTrip = BinaryMediaSpecHydrator.base64ToBytes(encoded);
  assert.equal(roundTrip.byteLength, largeBytes.byteLength);
  assert.deepEqual(roundTrip.slice(0, 32), largeBytes.slice(0, 32));
  assert.deepEqual(roundTrip.slice(-32), largeBytes.slice(-32));

  assert.equal(BinaryMediaSpecHydrator.isBinaryMediaPath("audio/data/part01.m4a"), true);
  assert.equal(BinaryMediaSpecHydrator.isBinaryMediaPath("hcip/data/quote.PDF"), true);
  assert.equal(BinaryMediaSpecHydrator.isBinaryMediaPath("AGENTS.md"), false);
  assert.equal(
    BinaryMediaSpecHydrator.normalizeRawFileRoute("audio/data/part 01.m4a"),
    "/raw-file?rel_path=audio/data/part%2001.m4a"
  );

  const fetchedRoutes = [];
  const fakeBridge = {
    async fetchRawFile(routeOrRel) {
      fetchedRoutes.push(routeOrRel);
      return {
        ok: true,
        status: 200,
        mimeType: "audio/mp4",
        sizeBytes: largeBytes.byteLength,
        bytes: largeBytes,
      };
    },
  };

  const hydrated = await BinaryMediaSpecHydrator.hydrateFileSpecs(
    [
      { name: "pack.txt", encoding: "utf-8", content: "# Text pack\n" },
      {
        name: "audiox__part01.m4a",
        rel_path: "audio/data/part01.m4a",
        mime_type: "audio/mp4",
        size_bytes: largeBytes.byteLength,
        is_binary: true,
        raw_url: "/raw-file?rel_path=audio/data/part01.m4a",
      },
    ],
    fakeBridge
  );

  assert.equal(hydrated.length, 2);
  assert.equal(hydrated[0].content, "# Text pack\n");
  assert.deepEqual(fetchedRoutes, ["/raw-file?rel_path=audio/data/part01.m4a"]);

  const binSpec = hydrated[1];
  assert.equal(binSpec.is_binary, true);
  assert.equal(binSpec.mimeType, "audio/mp4");
  assert.equal(binSpec.size_bytes, largeBytes.byteLength);
  assert.ok(binSpec.blob instanceof Blob);
  assert.ok(binSpec.file instanceof File);
  assert.equal(binSpec.file.name, "audiox__part01.m4a");
  assert.equal(binSpec.file.size, largeBytes.byteLength);
  assert.equal(binSpec.encoding, "base64");
  assert.equal(binSpec.content, encoded);

  const secondPass = await BinaryMediaSpecHydrator.hydrateFileSpecs(hydrated, fakeBridge);
  assert.equal(fetchedRoutes.length, 1, "Already-hydrated File Blob must not re-fetch");
  assert.equal(secondPass[1].file, binSpec.file);
});

test("test_enqueueTargetNewAttach_fifoAndPacing", async () => {
  let now = 50_000;
  const sleeps = [];
  const events = [];
  const owner = {};

  function strictGlobalSleep(ms) {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    sleeps.push(ms);
    now += ms;
    return Promise.resolve();
  }

  const [a, b, c] = await Promise.all(
    ["first", "second", "third"].map((label) =>
      BinaryMediaSpecHydrator.enqueueTargetNewAttach(
        owner,
        async (ctx) => {
          events.push({ label, at: now, cleanSlate: ctx.cleanSlate, claimId: ctx.claimId });
          now += 1000;
          return { ok: true, label, claimId: ctx.claimId };
        },
        {
          minIntervalMs: 8000,
          nowFn: () => now,
          sleepFn: strictGlobalSleep,
        }
      )
    )
  );

  assert.equal(a.ok && b.ok && c.ok, true);
  assert.deepEqual(
    events.map((e) => e.label),
    ["first", "second", "third"]
  );
  assert.equal(events[0].cleanSlate, true);
  assert.notEqual(events[0].claimId, events[1].claimId);
  assert.notEqual(events[1].claimId, events[2].claimId);
  assert.deepEqual(sleeps, [8000, 8000]);
});

test("test_readBinaryFetchResponse_duration", async () => {
  const payload = new Uint8Array([1, 2, 3, 4]);
  const headers = new Map([
    ["content-type", "audio/mp4"],
    ["x-wmc-audio-duration-sec", "1800"],
  ]);
  const fakeResp = {
    ok: true,
    status: 200,
    headers: { get: (k) => headers.get(String(k).toLowerCase()) || null },
    arrayBuffer: async () => payload.buffer,
  };
  const parsed = await BinaryMediaSpecHydrator.readBinaryFetchResponse(fakeResp);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.durationSec, 1800);
  assert.equal(parsed.duration_sec, 1800);

  const norm = BinaryMediaSpecHydrator.normalizeRawFetchResult("audio/data/a.aac", parsed);
  assert.equal(norm.mimeType, "audio/mp4");
  assert.equal(norm.duration_sec, 1800);
  assert.equal(BinaryMediaSpecHydrator.inferMediaMimeType("clip.aac"), "audio/aac");
  assert.equal(BinaryMediaSpecHydrator.inferMediaMimeType("clip.opus"), "audio/opus");

  const hydrated = await BinaryMediaSpecHydrator.hydrateSingleSpec(
    { name: "clip.m4a", is_binary: true, raw_url: "/raw-file?rel_path=audio/data/clip.m4a" },
    { fetchRawFile: async () => parsed }
  );
  assert.equal(hydrated.duration_sec, 1800);
  assert.equal(hydrated.durationSec, 1800);
});

test("test_toLightweightDescriptor_binary", () => {
  const payload = new Uint8Array([10, 20, 30, 40, 50]);
  const desc = BinaryMediaSpecHydrator.toLightweightDescriptor({
    name: "wave2_chunk01.m4a",
    rel_path: "audio/data/wave2_chunk01.m4a",
    raw_url: "/raw-file?rel_path=audio/data/wave2_chunk01.m4a",
    is_binary: true,
    duration_sec: 1200,
    bytes: payload,
    base64: "ChQeKDI=",
    encoding: "base64",
    content: "ChQeKDI=",
    blob: new Blob([payload], { type: "audio/mp4" }),
    file: new File([payload], "wave2_chunk01.m4a", { type: "audio/mp4" }),
  });
  assert.equal(desc.name, "wave2_chunk01.m4a");
  assert.equal(desc.rel_path, "audio/data/wave2_chunk01.m4a");
  assert.equal(desc.raw_url, "/raw-file?rel_path=audio/data/wave2_chunk01.m4a");
  assert.equal(desc.is_binary, true);
  assert.equal(desc.size_bytes, 5);
  assert.equal(desc.bytes, 5);
  assert.equal(desc.duration_sec, 1200);
  assert.equal(desc.mime_type, "audio/mp4");
  assert.equal("content" in desc, false);
  assert.equal("base64" in desc, false);
  assert.equal("encoding" in desc, false);
  assert.equal("blob" in desc, false);
  assert.equal("file" in desc, false);

  const textSpec = { name: "pack.txt", encoding: "utf-8", content: "hello" };
  assert.equal(BinaryMediaSpecHydrator.toLightweightDescriptor(textSpec), textSpec);
});

test("test_sanitizeSpecsForIpc_mixed", async () => {
  const raw = new Uint8Array(64);
  let fetchCalls = 0;
  const textSpec = { name: "prompt_pack.txt", encoding: "utf-8", content: "abc" };
  const bloatedSpec = {
    name: "part02.m4a",
    rel_path: "audio/data/part02.m4a",
    raw_url: "/raw-file?rel_path=audio/data/part02.m4a",
    is_binary: true,
    size_bytes: 7300000,
    duration_sec: 900,
    bytes: raw,
    encoding: "base64",
    content: "AAAA",
  };
  const sanitized = BinaryMediaSpecHydrator.sanitizeSpecsForIpc([textSpec, bloatedSpec]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0], textSpec);
  assert.equal(sanitized[1].is_binary, true);
  assert.equal(sanitized[1].raw_url, "/raw-file?rel_path=audio/data/part02.m4a");
  assert.equal(sanitized[1].duration_sec, 900);
  assert.equal(sanitized[1].bytes instanceof Uint8Array, false);
  assert.equal("content" in sanitized[1], false);

  const descOnly = await BinaryMediaSpecHydrator.hydrateSingleSpec(
    bloatedSpec,
    {
      fetchRawFile: async () => {
        fetchCalls += 1;
        return { ok: true };
      },
    },
    { descriptorOnly: true }
  );
  assert.equal(fetchCalls, 0);
  assert.equal(descOnly.raw_url, "/raw-file?rel_path=audio/data/part02.m4a");
  assert.equal("content" in descOnly, false);
});
