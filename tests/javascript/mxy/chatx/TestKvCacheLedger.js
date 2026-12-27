import test from "node:test";
import assert from "node:assert/strict";
import { KvCacheLedger } from "../../../../lib/javascript/mxy/chatx/KvCacheLedger.js";
import { PromptAttachmentInjector } from "../../../../lib/javascript/mxy/chatx/PromptAttachmentInjector.js";

test("KvCacheLedger tracks retained KV tokens, adaptive soft/hard context gates, staleness, and compaction", () => {
  const workspaceFiles = [
    {
      rel_path: "tasks/tasks_bundle.txt",
      name: "tasks_bundle.txt",
      bytes: 210000,
      mtime: 2000,
      sha256_12: "new_disk_sha1",
    },
    {
      rel_path: "hcip/data/hcip_llm_v11.md",
      name: "hcip_llm_v11.md",
      bytes: 100000,
      mtime: 1500,
      sha256_12: "same_sha_v11",
    },
  ];

  const uploadedRegistry = new Map([
    [
      "tasks_bundle.txt",
      {
        name: "tasks_bundle.txt",
        rel_path: "tasks/tasks_bundle.txt",
        bytes: 210000,
        mtime: 1000,
        sha256_12: "old_upl_sha0",
        manifestFileHashes: { "tasks/bin/sync_todos.py": "d714353521ca" },
      },
    ],
  ]);

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["tasks_bundle.txt", "hcip_llm_v11.md"],
      promptText: "[HIGH]\nReview todo",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Review todo",
      thinking: { thoughtTokens: 12000, durationSec: 18 },
      visibleOutputTokens: 2000,
      outputCeilingPct: 21.4,
      telemetry: { compacted: false, reportedTokens: null, runtimeEffort: "HIGH (1.00)" },
    },
    {
      turnNumber: 2,
      attachedChips: [],
      promptText: "Follow up",
      promptGear: "NONE",
      promptPreview: "Follow up",
      thinking: { thoughtTokens: 8000, durationSec: 9 },
      visibleOutputTokens: 1500,
      outputCeilingPct: 14.5,
      telemetry: { compacted: false, reportedTokens: null, runtimeEffort: "HIGH (1.00)" },
    },
  ];

  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, uploadedRegistry);
  const t1ExpectedIn = Math.ceil(210000 / 3.5) + Math.ceil(100000 / 4.0);
  assert.ok(ledger.retainedKvTokens > t1ExpectedIn + 3500);
  assert.ok(ledger.retainedKvTokens < t1ExpectedIn + 5000);
  assert.equal(ledger.seedTokens, ledger.turnMetrics[0].inputTokens);
  assert.equal(ledger.softGateTokens, 680000);
  assert.equal(ledger.hardWallTokens, 780000);
  assert.equal(ledger.band, "GREEN");
  assert.equal(ledger.activeBaseHashes["tasks/bin/sync_todos.py"], "d714353521ca");

  const byRel = Object.fromEntries(ledger.kvFiles.map((f) => [f.relPath, f]));
  assert.equal(byRel["tasks/tasks_bundle.txt"].status, KvCacheLedger.FILE_STATUS.STALE_ON_DISK);
  assert.equal(byRel["tasks/tasks_bundle.txt"].needsReattach, true);
  assert.equal(byRel["hcip/data/hcip_llm_v11.md"].status, KvCacheLedger.FILE_STATUS.ACTIVE);

  turns.push({
    turnNumber: 3,
    attachedChips: [],
    promptText: "Next",
    promptGear: "HIGH",
    promptPreview: "Next",
    thinking: { thoughtTokens: 500 },
    visibleOutputTokens: 400,
    outputCeilingPct: 1.4,
    telemetry: { compacted: true, reportedTokens: 845000, runtimeEffort: "HIGH (1.00)" },
  });
  const compLedger = KvCacheLedger.computeLedger(turns, workspaceFiles, uploadedRegistry);
  assert.equal(compLedger.compactedDetected, true);
  assert.equal(compLedger.band, "RED");
  assert.ok(compLedger.kvFiles.every((f) => f.status === KvCacheLedger.FILE_STATUS.COMPACTED));
});

test("KvCacheLedger resolves ellipsis-truncated chips without colliding slim vs _all bundles", () => {
  const workspaceFiles = [
    {
      rel_path: "tasks/tasks_bundle.txt",
      name: "tasks_bundle.txt",
      bytes: 180000,
      mtime: 1000,
      sha256_12: "slim_todo_12",
    },
    {
      rel_path: "tasks/tasks_bundle_all.txt",
      name: "tasks_bundle_all.txt",
      bytes: 283014,
      mtime: 1000,
      sha256_12: "full_todo_12",
    },
    {
      rel_path: "chatx/chatx_bundle_all.txt",
      name: "chatx_bundle_all.txt",
      bytes: 248433,
      mtime: 1000,
      sha256_12: "full_gemx_12",
    },
    {
      rel_path: "Makefile",
      name: "Makefile",
      bytes: 4900,
      mtime: 1000,
      sha256_12: "root_make_12",
    },
    {
      rel_path: "hcip/data/hcip_master_v11.md",
      name: "hcip_master_v11.md",
      bytes: 220000,
      mtime: 1000,
      sha256_12: "mast_v11_sha",
    },
    {
      rel_path: "hcip/data/hcip_master_v11_addendum.md",
      name: "hcip_master_v11_addendum.md",
      bytes: 18000,
      mtime: 1000,
      sha256_12: "add_v11_sha_",
    },
  ];

  const turns = [
    {
      turnNumber: 1,
      attachedChips: [
        "tasks_bundle_\u2026.txt",
        "chatx_bundle_\u2026.txt",
        "Makefile",
        "hcip_master_v11\u2026.md",
        "hcip_master_v11\u2026.md",
      ],
      promptText: "[MED]\nCheck all 5 attachments",
      promptGear: "MED",
      promptPreview: "[MED] Check all 5 attachments",
      thinking: { thoughtTokens: 1000 },
      visibleOutputTokens: 500,
      outputCeilingPct: 2.3,
      telemetry: { compacted: false, reportedTokens: null, runtimeEffort: "HIGH (1.00)" },
    },
  ];

  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, new Map());
  const resolvedRels = ledger.kvFiles.map((f) => f.relPath);
  assert.deepEqual(resolvedRels, [
    "tasks/tasks_bundle_all.txt",
    "chatx/chatx_bundle_all.txt",
    "Makefile",
    "hcip/data/hcip_master_v11.md",
    "hcip/data/hcip_master_v11_addendum.md",
  ]);
});

test("KvCacheLedger disambiguates ./AGENTS.md vs tasks/docs/AGENTS.md, expands heavy packs to 740k soft gate, and preserves ambiguous rows", () => {
  const workspaceFiles = [
    {
      rel_path: "AGENTS.md",
      name: "AGENTS.md",
      bytes: 3810,
      mtime: 1000,
      sha256_12: "root_agents1",
    },
    {
      rel_path: "tasks/docs/AGENTS.md",
      name: "AGENTS.md",
      bytes: 1277,
      mtime: 1000,
      sha256_12: "todo_agents2",
    },
    {
      rel_path: "tasks/bin/sync_todos.py",
      name: "sync_todos.py",
      bytes: 12877,
      mtime: 2000,
      sha256_12: "new_sync_sha",
    },
    {
      rel_path: null,
      external_only: true,
      name: "unified_handoff_pack.txt",
      bytes: 1580000,
      mtime: 1500,
      sha256_12: "pack_sha_123",
      manifest_files: [
        {
          rel_path: "tasks/docs/AGENTS.md",
          lines: 20,
          bytes: 1277,
          sha256_12: "todo_agents2",
          live_disk_sha12: "todo_agents2",
        },
        {
          rel_path: "tasks/bin/sync_todos.py",
          lines: 304,
          bytes: 12877,
          sha256_12: "old_sync_sha",
          live_disk_sha12: "new_sync_sha",
        },
      ],
    },
  ];

  const injector = new PromptAttachmentInjector({
    sessionStore: null,
    workspaceFiles,
  });
  injector.recordUploadedFile({
    name: "AGENTS.md",
    bytes: 3810,
    sha256_12: "root_agents1",
    isActualUpload: true,
  });
  injector.recordUploadedFile({
    name: "AGENTS.md",
    bytes: 1277,
    sha256_12: "todo_agents2",
    isActualUpload: true,
    allowDuplicateImmediate: true,
  });

  const disambiguatedLedger = KvCacheLedger.computeLedger(
    [
      {
        turnNumber: 1,
        attachedChips: ["AGENTS.md", "unified_handoff_pack.txt"],
        promptText: "First turn",
        promptGear: "HIGH",
        promptPreview: "First turn",
        thinking: { thoughtTokens: 500 },
        visibleOutputTokens: 400,
        outputCeilingPct: 1.4,
      },
      {
        turnNumber: 2,
        attachedChips: ["AGENTS.md"],
        promptText: "Second turn",
        promptGear: "MED",
        promptPreview: "Second turn",
        thinking: { thoughtTokens: 300 },
        visibleOutputTokens: 200,
        outputCeilingPct: 0.8,
      },
    ],
    workspaceFiles,
    injector.uploadedRegistry
  );

  assert.equal(disambiguatedLedger.kvFiles.length, 3);
  assert.ok(disambiguatedLedger.seedTokens > 450000);
  assert.equal(disambiguatedLedger.softGateTokens, 740000);
  assert.equal(disambiguatedLedger.hardWallTokens, 780000);
  assert.equal(disambiguatedLedger.kvFiles[0].relPath, "AGENTS.md");
  assert.equal(disambiguatedLedger.kvFiles[2].relPath, "tasks/docs/AGENTS.md");
  assert.equal(disambiguatedLedger.activeBaseHashes["AGENTS.md"], "root_agents1");
  assert.equal(disambiguatedLedger.activeBaseHashes["tasks/docs/AGENTS.md"], "todo_agents2");

  const packEntry = disambiguatedLedger.kvFiles[1];
  assert.equal(packEntry.isExternalPack, true);
  assert.equal(packEntry.constituentFiles.length, 2);
  assert.equal(packEntry.constituentFiles[0].status, "ACTIVE");
  assert.equal(packEntry.constituentFiles[1].status, "STALE_ON_DISK");
  assert.equal(packEntry.status, "STALE_ON_DISK");

  const unrecordedLedger = KvCacheLedger.computeLedger(
    [
      {
        turnNumber: 1,
        attachedChips: ["AGENTS.md", "AGENTS.md"],
        promptText: "Legacy chat",
        promptGear: "NONE",
        promptPreview: "Legacy chat",
        thinking: { thoughtTokens: 0 },
        visibleOutputTokens: 100,
        outputCeilingPct: 0.2,
      },
    ],
    workspaceFiles,
    new Map()
  );
  assert.equal(unrecordedLedger.kvFiles.length, 2);
  assert.equal(unrecordedLedger.kvFiles[0].isAmbiguous, true);
  assert.equal(unrecordedLedger.kvFiles[1].isAmbiguous, true);
  assert.equal(unrecordedLedger.activeBaseHashes["AGENTS.md"], undefined);
});

test("Same-session writes to Turn-1 METACLAW pack files override constituent base hashes without spurious 409 conflicts", () => {
  const memRaw = new Map();
  const memSession = {
    getItem: (k) => (memRaw.has(k) ? memRaw.get(k) : null),
    setItem: (k, v) => memRaw.set(k, String(v)),
    removeItem: (k) => memRaw.delete(k),
  };

  const workspaceFiles = [
    {
      rel_path: "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
      name: "GemxConfig.js",
      bytes: 33100,
      mtime: 1000,
      sha256_12: "604482f4f79f",
    },
    {
      rel_path: "chatx/lib/javascript/mxy/chatx/KvCacheLedger.js",
      name: "KvCacheLedger.js",
      bytes: 24100,
      mtime: 2500,
      sha256_12: "aabbccddeeff",
    },
    {
      rel_path: null,
      external_only: true,
      name: "sprint_2d_r_seed_pack.txt",
      bytes: 306184,
      mtime: 1000,
      sha256_12: "seed_pack_01",
      manifest_files: [
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/GemxConfig.js",
          lines: 808,
          bytes: 33100,
          sha256_12: "604482f4f79f",
        },
        {
          rel_path: "chatx/lib/javascript/mxy/chatx/KvCacheLedger.js",
          lines: 674,
          bytes: 23560,
          sha256_12: "7e5e23d22fd8",
        },
      ],
    },
  ];

  const injector = new PromptAttachmentInjector({
    sessionStore: memSession,
    workspaceFiles,
    getPathScope: () => "/app/chat_pack_no_409",
  });
  injector.recordUploadedFile({
    name: "sprint_2d_r_seed_pack.txt",
    uploadName: "sprint_2d_r_seed_pack.txt",
    bytes: 306184,
    sha256_12: "seed_pack_01",
    manifestEntries: workspaceFiles[2].manifest_files.map((m) => ({ ...m })),
    isActualUpload: true,
  });

  injector.recordAppliedHashes({ "./chatx/lib/javascript/mxy/chatx/KvCacheLedger.js": "AABBCCDDEEFF" });

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["sprint_2d_r_seed_pack.txt"],
      attachedChipHints: [{ name: "sprint_2d_r_seed_pack.txt", approxBytes: 306184 }],
      promptText: "[HIGH]\nStage-0 Seed",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Stage-0 Seed",
      thinking: { thoughtTokens: 1200 },
      visibleOutputTokens: 800,
      outputCeilingPct: 3.1,
    },
  ];

  const ledgerAfterApply = KvCacheLedger.computeLedger(turns, workspaceFiles, injector.uploadedRegistry);
  assert.equal(
    ledgerAfterApply.activeBaseHashes["chatx/lib/javascript/mxy/chatx/KvCacheLedger.js"],
    "aabbccddeeff"
  );
  assert.equal(
    ledgerAfterApply.activeBaseHashes["chatx/lib/javascript/mxy/chatx/GemxConfig.js"],
    "604482f4f79f"
  );
  assert.equal(ledgerAfterApply.kvFiles[0].staleConstituentCount, 0);
  assert.equal(ledgerAfterApply.kvFiles[0].status, KvCacheLedger.FILE_STATUS.ACTIVE);

  const reloadedInjector = new PromptAttachmentInjector({
    sessionStore: memSession,
    workspaceFiles,
    getPathScope: () => "/app/chat_pack_no_409",
  });
  const reloadedLedger = KvCacheLedger.computeLedger(
    turns,
    workspaceFiles,
    reloadedInjector.uploadedRegistry
  );
  assert.equal(
    reloadedLedger.activeBaseHashes["chatx/lib/javascript/mxy/chatx/KvCacheLedger.js"],
    "aabbccddeeff"
  );
  assert.equal(reloadedLedger.kvFiles[0].staleConstituentCount, 0);
});

test("Micro-Sprint 2C-R7: KvCacheLedger forces YELLOW on Turns 20-23 and RED on Turns 24+ at 100k tokens while preserving ACTIVE files", () => {
  const workspaceFiles = [
    {
      rel_path: "AGENTS.md",
      name: "AGENTS.md",
      bytes: 11712,
      mtime: 1000,
      sha256_12: "67a954faccc2",
    },
  ];

  const makeLowTokenTurns = (count) =>
    Array.from({ length: count }, (_, idx) => ({
      turnNumber: idx + 1,
      attachedChips: idx === 0 ? ["AGENTS.md"] : [],
      promptText: `Turn ${idx + 1} concise prompt`,
      promptGear: "HIGH",
      promptPreview: `Turn ${idx + 1}`,
      thinking: { thoughtTokens: 400 },
      visibleOutputTokens: 4000,
      outputCeilingPct: 6.1,
      telemetry: { compacted: false, reportedTokens: null, runtimeEffort: "HIGH (1.00)" },
    }));

  const ledger19 = KvCacheLedger.computeLedger(makeLowTokenTurns(19), workspaceFiles, new Map(), {
    compacted: false,
    verifiedTurn: 19,
  });
  assert.ok(ledger19.effectiveContextTokens < 120000);
  assert.equal(ledger19.band, "GREEN");
  assert.equal(ledger19.turnBand, "GREEN");
  assert.equal(ledger19.turnAmberGateReached, false);
  assert.equal(ledger19.turnRedGateReached, false);

  const ledger20 = KvCacheLedger.computeLedger(makeLowTokenTurns(20), workspaceFiles, new Map(), {
    compacted: false,
    verifiedTurn: 20,
  });
  assert.ok(ledger20.effectiveContextTokens < 120000);
  assert.equal(ledger20.band, "YELLOW");
  assert.equal(ledger20.turnBand, "YELLOW");
  assert.equal(ledger20.turnAmberGateReached, true);
  assert.equal(ledger20.turnRedGateReached, false);
  assert.equal(ledger20.compactedDetected, false);

  const ledger23 = KvCacheLedger.computeLedger(makeLowTokenTurns(23), workspaceFiles, new Map(), {
    compacted: false,
    verifiedTurn: 23,
  });
  assert.equal(ledger23.band, "YELLOW");
  assert.equal(ledger23.turnAmberGateReached, true);
  assert.equal(ledger23.turnRedGateReached, false);

  const ledger24 = KvCacheLedger.computeLedger(makeLowTokenTurns(24), workspaceFiles, new Map(), {
    compacted: false,
    verifiedTurn: 24,
  });
  assert.ok(ledger24.effectiveContextTokens < 130000);
  assert.equal(ledger24.band, "RED");
  assert.equal(ledger24.turnBand, "RED");
  assert.equal(ledger24.turnAmberGateReached, false);
  assert.equal(ledger24.turnRedGateReached, true);
  assert.equal(ledger24.compactedDetected, false);
  assert.equal(ledger24.kvFiles[0].status, KvCacheLedger.FILE_STATUS.ACTIVE);
});

test("test_computeLedger_sliceReadsSeparate", () => {
  const symSlice = KvCacheLedger.parseSliceSpec("tasks/lib/Foo.py#Foo.run");
  assert.equal(symSlice.isSlice, true);
  assert.equal(symSlice.sliceKind, "symbol");
  assert.equal(symSlice.relPath, "tasks/lib/Foo.py");
  assert.equal(symSlice.sliceKey, "tasks/lib/Foo.py#Foo.run");

  const rangeSlice = KvCacheLedger.parseSliceSpec("chatx/lib/Bar.js#L10-L45");
  assert.equal(rangeSlice.isSlice, true);
  assert.equal(rangeSlice.sliceKind, "line_range");
  assert.equal(rangeSlice.relPath, "chatx/lib/Bar.js");
  assert.equal(rangeSlice.sliceKey, "chatx/lib/Bar.js#L10-L45");

  const workspaceFiles = [
    { rel_path: "tasks/lib/Foo.py", name: "Foo.py", bytes: 22000, mtime: 1000, sha256_12: "aaaa11112222" },
    { rel_path: "chatx/lib/Bar.js", name: "Bar.js", bytes: 18000, mtime: 1000, sha256_12: "bbbb33334444" },
    { rel_path: "core/lib/Full.js", name: "Full.js", bytes: 9000, mtime: 1000, sha256_12: "cccc55556666" },
  ];

  const injector = new PromptAttachmentInjector({ sessionStore: null, workspaceFiles });
  injector.recordUploadedFile({
    name: "read_t0_abcdef.txt",
    uploadName: "read_t0_abcdef.txt",
    bytes: 14500,
    sha256_12: "read_pack_01",
    manifestEntries: [
      {
        rel_path: "tasks/lib/Foo.py",
        requested_spec: "tasks/lib/Foo.py#Foo.run",
        is_slice: true,
        bytes: 900,
        sha256_12: "aaaa11112222",
      },
      {
        rel_path: "chatx/lib/Bar.js",
        requested_spec: "chatx/lib/Bar.js#L10-L45",
        line_range: [10, 45],
        is_slice: true,
        bytes: 1100,
        sha256_12: "bbbb33334444",
      },
      {
        rel_path: "core/lib/Full.js",
        bytes: 9000,
        sha256_12: "cccc55556666",
      },
    ],
    isActualUpload: true,
  });
  injector.recordAppliedHashes({
    "tasks/lib/Foo.py#Foo.run": "aaaa11112222",
    "chatx/lib/Bar.js#L10-L45": "bbbb33334444",
    "core/lib/Full.js": "cccc55556666",
  });

  const turns = [
    {
      turnNumber: 1,
      attachedChips: ["read_t0_abcdef.txt"],
      promptText: "[HIGH]\nRecon slice results",
      promptGear: "HIGH",
      promptPreview: "[HIGH] Recon slice results",
      thinking: { thoughtTokens: 600 },
      visibleOutputTokens: 900,
      outputCeilingPct: 1.5,
    },
  ];

  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, injector.uploadedRegistry);
  assert.equal(ledger.activeBaseHashes["tasks/lib/Foo.py"], undefined);
  assert.equal(ledger.activeBaseHashes["chatx/lib/Bar.js"], undefined);
  assert.equal(ledger.activeBaseHashes["core/lib/Full.js"], "cccc55556666");
  assert.equal(ledger.activeSliceHashes["tasks/lib/Foo.py#Foo.run"], "aaaa11112222");
  assert.equal(ledger.activeSliceHashes["chatx/lib/Bar.js#L10-L45"], "bbbb33334444");
  assert.equal(ledger.kvFiles[0].constituentFiles[0].isSlice, true);
  assert.equal(ledger.kvFiles[0].constituentFiles[1].sliceKind, "line_range");
  assert.equal(ledger.kvFiles[0].constituentFiles[2].isSlice, false);
});

test("test_computeLedger_ignoresFooterInflation", () => {
  const workspaceFiles = [
    { rel_path: "AGENTS.md", name: "AGENTS.md", bytes: 24000, mtime: 1000, sha256_12: "aabb11223344" },
  ];
  const turns = Array.from({ length: 7 }, (_, idx) => ({
    turnNumber: idx + 1,
    attachedChips: idx === 0 ? ["AGENTS.md"] : [],
    promptText: `[HIGH]\nTurn ${idx + 1} deterministic prompt`,
    promptGear: "HIGH",
    promptPreview: `Turn ${idx + 1}`,
    thinking: { thoughtTokens: 1200 },
    visibleOutputTokens: 2500,
    outputCeilingPct: 3.8,
    telemetry: {
      compacted: idx === 6,
      reportedTokens: idx === 6 ? 1050000 : (idx + 1) * 18000,
      runtimeEffort: "HIGH (1.00)",
    },
  }));

  const verifiedLedger = KvCacheLedger.computeLedger(turns, workspaceFiles, new Map(), {
    compacted: false,
    verifiedTurn: 7,
  });
  assert.equal(verifiedLedger.effectiveContextTokens, verifiedLedger.retainedKvTokens);
  assert.ok(verifiedLedger.effectiveContextTokens < 50000);
  assert.equal(verifiedLedger.latestReportedTokens, 1050000);
  assert.equal(verifiedLedger.band, "GREEN");
  assert.equal(verifiedLedger.compactedDetected, false);
  assert.equal(verifiedLedger.kvFiles[0].status, KvCacheLedger.FILE_STATUS.ACTIVE);

  turns[6].telemetry.compacted = false;
  const unverifiedInflated = KvCacheLedger.computeLedger(turns, workspaceFiles, new Map(), null);
  assert.equal(unverifiedInflated.effectiveContextTokens, unverifiedInflated.retainedKvTokens);
  assert.equal(unverifiedInflated.band, "GREEN");
  assert.equal(unverifiedInflated.compactedDetected, false);
  assert.ok(unverifiedInflated.ceilingPct < 10);

  turns[6].kvVerification = { verified: false, compacted: true };
  const realCompacted = KvCacheLedger.computeLedger(turns, workspaceFiles, new Map(), {
    compacted: true,
    compactedAtTurn: 7,
  });
  assert.equal(realCompacted.compactedDetected, true);
  assert.equal(realCompacted.band, "RED");
});

test("test_estimateAttachmentTokens_audio", () => {
  const bytes30Min = 7372800;
  assert.equal(
    KvCacheLedger.estimateAttachmentTokens(bytes30Min, "audio/data/part01.m4a", { duration_sec: 1800 }),
    57600
  );
  assert.equal(
    KvCacheLedger.estimateAttachmentTokens(bytes30Min, "audio/data/mtg_00h30m00s_to_01h00m00s.m4a"),
    57600
  );
  for (const ext of [".m4a", ".mp3", ".aac", ".ogg", ".opus", ".flac"]) {
    assert.equal(
      KvCacheLedger.estimateAttachmentTokens(bytes30Min, `audio/data/clip${ext}`),
      Math.ceil(bytes30Min / 128)
    );
  }
  assert.equal(
    KvCacheLedger.estimateAttachmentTokens(960000, "audio/data/tone.wav", { durationSec: 30 }),
    960
  );
});

test("test_estimateAttachmentTokens_image", () => {
  for (const ext of [".png", ".jpg", ".jpeg", ".webp", ".gif"]) {
    assert.equal(KvCacheLedger.estimateAttachmentTokens(4200000, `hcip/data/img${ext}`), 1032);
  }
  assert.equal(
    KvCacheLedger.estimateAttachmentTokens(4200000, "hcip/data/img.png", { imageTileTokens: 2048 }),
    2048
  );
  assert.equal(KvCacheLedger.estimateAttachmentTokens(4000, "AGENTS.md"), 1000);
});

test("test_computeLedger_audioChunks", () => {
  const chunkBytes = 7372800;
  const workspaceFiles = Array.from({ length: 5 }, (_, idx) => ({
    rel_path: `audio/data/m1/part0${idx + 1}_00h00m00s_to_00h30m00s.m4a`,
    name: `part0${idx + 1}_00h00m00s_to_00h30m00s.m4a`,
    bytes: chunkBytes,
    duration_sec: 1800,
    mtime: 1000,
    sha256_12: `aaaa0000000${idx + 1}`,
  }));
  const turns = workspaceFiles.map((wf, idx) => ({
    turnNumber: idx + 1,
    attachedChips: [wf.name],
    promptText: `[MED]\nTranscribe chunk ${idx + 1}`,
    promptGear: "MED",
    promptPreview: `Transcribe chunk ${idx + 1}`,
    thinking: { thoughtTokens: 500 },
    visibleOutputTokens: 3000,
    outputCeilingPct: 4.5,
  }));

  const ledger = KvCacheLedger.computeLedger(turns, workspaceFiles, new Map());
  assert.equal(ledger.turnMetrics[0].attachedFileTokens, 57600);
  assert.equal(ledger.band, "GREEN");
  assert.equal(ledger.compactedDetected, false);
  assert.ok(ledger.effectiveContextTokens < 350000);

  const stagedLedger = KvCacheLedger.computeLedger([], workspaceFiles, {
    uploadEvents: [{ name: workspaceFiles[0].name, rel_path: workspaceFiles[0].rel_path, bytes: chunkBytes, duration_sec: 1800 }],
  });
  assert.equal(stagedLedger.seedTokens, 57600);
});
