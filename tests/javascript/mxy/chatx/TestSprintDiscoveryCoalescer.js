import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";
import { SprintDiscoveryCoalescer } from "../../../../lib/javascript/mxy/chatx/SprintDiscoveryCoalescer.js";

test("test_clampAndResolveTurnNumber_atLeastOne", () => {
  assert.equal(SprintDiscoveryCoalescer.clampTurnNumber(0, 1), 1);
  assert.equal(SprintDiscoveryCoalescer.clampTurnNumber(-4, 0), 1);
  assert.equal(SprintDiscoveryCoalescer.clampTurnNumber(false, 2), 2);
  assert.equal(SprintDiscoveryCoalescer.clampTurnNumber(5, 1), 5);

  assert.equal(
    SprintDiscoveryCoalescer.resolveTurnNumber([{ turnNumber: 0 }], [{ turnNumber: 0 }], 0),
    1
  );
  assert.equal(
    SprintDiscoveryCoalescer.resolveTurnNumber([{ turnNumber: 3 }], [{ turnNumber: 2 }], 1),
    3
  );
  assert.equal(
    SprintDiscoveryCoalescer.resolveTurnNumber([], [{ turnNumber: 4 }], 1),
    4
  );
});

test("test_collectTurnDiscovery_mergesReadAndProbe", () => {
  const rawRead = "[READ]\nAGENTS.md\ntasks/Makefile\n[/READ]";
  const rawProbe = "[READ] chatx/bin/check_chatx.js#main\n[PROBE]\ncmd: git status -sb\n[/PROBE]";
  const blk1 = {
    blockId: "r-only",
    turnNumber: 1,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  const blk2 = {
    blockId: "rp-mix",
    turnNumber: 1,
    rawText: rawProbe,
    ...GemxConfig.inspectCapturePayload(rawProbe),
  };

  const out = SprintDiscoveryCoalescer.collectTurnDiscovery([blk1, blk2]);
  assert.equal(out.readBlocks.length, 2);
  assert.equal(out.probeBlocks.length, 1);
  assert.equal(out.emailReadBlocks.length, 0);
  assert.deepEqual(out.readPaths, [
    "AGENTS.md",
    "tasks/Makefile",
    "chatx/bin/check_chatx.js#main",
  ]);
});

test("test_collectTurnDiscovery_email", () => {
  const rawEmailRead = '[EMAIL_READ]\n{"query":"from:alice@example.com"}\n[/EMAIL_READ]';
  const rawEmailDraft = '[EMAIL_DRAFT]\n{"to":["a@example.com"],"subject":"Hi","body_md":"ok"}\n[/EMAIL_DRAFT]';
  const erBlk = { blockId: "er-1", turnNumber: 1, rawText: rawEmailRead, channels: ["EMAIL_READ"] };
  const edBlk = { blockId: "ed-1", turnNumber: 1, rawText: rawEmailDraft, channels: ["EMAIL_DRAFT"] };
  const rBlk = { blockId: "r-1", turnNumber: 1, rawText: "[READ]\nAGENTS.md\n[/READ]", channels: ["READ"] };

  const out = SprintDiscoveryCoalescer.collectTurnDiscovery([rBlk, erBlk, edBlk]);
  assert.equal(out.readBlocks.length, 1);
  assert.equal(out.emailReadBlocks.length, 1);
  assert.equal(out.emailReadBlocks[0].blockId, "er-1");
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([{ turnNumber: 1, captureBlocks: [erBlk] }]), 1);
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([{ turnNumber: 1, captureBlocks: [edBlk] }]), 0);
});

test("test_markBlocksEvaluated_email", () => {
  const marked = [];
  const ctrl = {
    emailReadController: { markEvaluated: (id) => marked.push(id) },
  };
  const erBlk = { blockId: "er-mark", rawText: '[EMAIL_READ]\n{"query":"test"}\n[/EMAIL_READ]', channels: ["EMAIL_READ"] };
  const edBlk = { blockId: "ed-skip", rawText: '[EMAIL_DRAFT]\n{"to":["a@b.com"]}\n[/EMAIL_DRAFT]', channels: ["EMAIL_DRAFT"] };

  SprintDiscoveryCoalescer.markBlocksEvaluated(ctrl, [], [], { emailReadBlocks: [erBlk, edBlk] });
  assert.deepEqual(marked, ["er-mark"]);
});

test("test_normalizeAndCoalesceSpecs_singlePack", () => {
  const readSpec = {
    name: "read_t0_112233.txt",
    rel_path: "tasks/data/.packs/read_t0_112233.txt",
    content: "# READ\n[WMC-FILE-PAD id=F1 file=read_t0_112233.txt: 1=aaaaaa]\n",
    file_pad: { file_id: "F1", file_name: "read_t0_112233.txt", slots: { "1": "aaaaaa" } },
  };
  const probeSpec = {
    name: "probe_t0_445566.txt",
    rel_path: "tasks/data/.packs/probe_t0_445566.txt",
    content: "# PROBE\n[WMC-FILE-PAD id=F1 file=probe_t0_445566.txt: 1=bbbbbb]\n",
    file_pad: { file_id: "F1", file_name: "probe_t0_445566.txt", slots: { "1": "bbbbbb" } },
  };

  const single = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(
    [readSpec],
    "Attached read_t0_112233.txt",
    0,
    "/app/chat_a",
    { isCombined: false }
  );
  assert.equal(single.specs.length, 1);
  assert.equal(single.specs[0].name, "read_t1_112233.txt");
  assert.match(single.replyText, /read_t1_112233\.txt/);

  const merged = SprintDiscoveryCoalescer.normalizeAndCoalesceSpecs(
    [readSpec, probeSpec],
    "Read read_t0_112233.txt and probe probe_t0_445566.txt",
    2,
    "/app/chat_a",
    { isCombined: true }
  );
  assert.equal(merged.specs.length, 1);
  assert.match(merged.specs[0].name, /^discovery_t2_[0-9a-f]{6}\.txt$/);
  assert.equal(merged.replyText.includes("read_t0_112233.txt"), false);
  assert.equal(merged.replyText.includes("probe_t0_445566.txt"), false);
  assert.ok(merged.replyText.includes(merged.specs[0].name));
});

test("test_executeCoalescedEmailRead_pack", async () => {
  const reqs = [];
  const marked = [];
  const bigBody = "Subject: Thread\n" + "line of email body text\n".repeat(600);
  const ctrl = {
    pathScopeGetter: () => "/app/mail_chat",
    emailReadController: { markEvaluated: (id) => marked.push(id) },
    injector: { recordUploadedFile() {}, recordAppliedHashes() {} },
    bridge: {
      sessionId: "gemx:9",
      tabId: 9,
      chatScope: "/app/mail_chat",
      async emailRequest(method, route, body) {
        reqs.push({ method, route, body });
        return { ok: true, status: 200, data: { ok: true, formatted_reply: bigBody, file_specs: [] } };
      },
    },
  };
  const erBlk = { blockId: "er-big", turnNumber: 2, rawText: '[EMAIL_READ]\n{"query":"invoice"}\n[/EMAIL_READ]', channels: ["EMAIL_READ"] };
  const edBlk = { blockId: "ed-no", turnNumber: 2, rawText: '[EMAIL_DRAFT]\n{"to":["a@b.com"]}\n[/EMAIL_DRAFT]', channels: ["EMAIL_DRAFT"] };

  const skipped = await SprintDiscoveryCoalescer.executeCoalescedEmailRead(ctrl, { emailReadBlocks: [edBlk], turnNumber: 2 });
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);
  assert.equal(reqs.length, 0);

  const res = await SprintDiscoveryCoalescer.executeCoalescedEmailRead(ctrl, { emailReadBlocks: [erBlk, edBlk], turnNumber: 2 });
  assert.equal(res.ok, true);
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].route, "/email-read");
  assert.equal(res.fileSpecs.length, 1);
  assert.match(res.fileSpecs[0].name, /^email_read_t2_[0-9a-f]{6}\.txt$/);
  assert.ok(res.formattedBody.includes(res.fileSpecs[0].name));
  assert.deepEqual(marked, ["er-big"]);
});

test("test_executeCoalescedProbe_email", async () => {
  const emailCalls = [];
  const markedEmail = [];
  const readCtrl = new ReadCardController({ sessionStore: null, pathScope: "/app/c2" });
  const probeCtrl = new ProbeCardController({ sessionStore: null, pathScope: "/app/c2", readController: readCtrl });
  const ctrl = {
    readController: readCtrl,
    probeController: probeCtrl,
    emailReadController: { markEvaluated: (id) => markedEmail.push(id) },
    pathScopeGetter: () => "/app/c2",
    injector: { recordUploadedFile() {}, recordAppliedHashes() {} },
    bridge: {
      async runProbe() {
        return {
          ok: true,
          status: 200,
          data: {
            coalesced_read: true,
            packed: true,
            file_specs: [{ name: "probe_t3_111111.txt", packed: true, content: "# PROBE\n" }],
            formatted_reply: "[MED]\n### [PROBE] (probe_t3_111111.txt)",
          },
        };
      },
      async emailRequest(method, route, body) {
        emailCalls.push({ method, route, body });
        return {
          ok: true,
          status: 200,
          data: {
            packed: true,
            file_specs: [{ name: "email_read_t0_222222.txt", packed: true, content: "# EMAIL\n" }],
            formatted_reply: "### [EMAIL_READ] (email_read_t0_222222.txt)",
          },
        };
      },
    },
  };
  const pBlk = { blockId: "p-e", turnNumber: 3, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", isProbeBlock: true };
  const erBlk = { blockId: "er-e", turnNumber: 3, rawText: '[EMAIL_READ]\n{"query":"rfq"}\n[/EMAIL_READ]', channels: ["EMAIL_READ"] };
  const edBlk = { blockId: "ed-e", turnNumber: 3, rawText: '[EMAIL_DRAFT]\n{"to":["x@y.com"]}\n[/EMAIL_DRAFT]', channels: ["EMAIL_DRAFT"] };

  const res = await SprintDiscoveryCoalescer.executeCoalescedProbe(ctrl, {
    probeBlocks: [pBlk],
    readBlocks: [],
    emailReadBlocks: [erBlk, edBlk],
    readPaths: [],
    gear: "MED",
    turnNumber: 3,
  });
  assert.equal(res.ok, true);
  assert.equal(emailCalls.length, 1);
  assert.equal(emailCalls[0].route, "/email-read");
  assert.equal(res.fileSpecs.length, 1);
  assert.match(res.fileSpecs[0].name, /^discovery_t3_[0-9a-f]{6}\.txt$/);
  assert.equal(probeCtrl.hasAutoEvaluated("p-e"), true);
  assert.deepEqual(markedEmail, ["er-e"]);
});

test("test_executeCoalescedProbe_serverSinglePack", async () => {
  let readFilesCalls = 0;
  const probeCalls = [];
  const readCtrl = new ReadCardController({ sessionStore: null, pathScope: "/app/c1" });
  const probeCtrl = new ProbeCardController({ sessionStore: null, pathScope: "/app/c1", readController: readCtrl });

  const ctrl = {
    readController: readCtrl,
    probeController: probeCtrl,
    pathScopeGetter: () => "/app/c1",
    injector: { recordUploadedFile() {}, recordAppliedHashes() {} },
    bridge: {
      sessionId: "gemx:12",
      tabId: 12,
      chatScope: "/app/c1",
      async readFiles() {
        readFilesCalls += 1;
        return { ok: true, data: { formatted_reply: "should not be called" } };
      },
      async runProbe(raw, opts) {
        probeCalls.push({ raw, opts });
        return {
          ok: true,
          status: 200,
          data: {
            coalesced_read: true,
            packed: true,
            file_specs: [
              {
                name: "discovery_t1_abcdef.txt",
                rel_path: "tasks/data/.packs/discovery_t1_abcdef.txt",
                packed: true,
                bytes: 16200,
                lines: 340,
                sha256_12: "abcdef123456",
                content: "# METACLAW DISCOVERY PACK\n[WMC-FILE-PAD id=F1 file=discovery_t1_abcdef.txt: 1=123456]\n",
              },
            ],
            formatted_reply: "[HIGH]\n### [READ] + [PROBE] Discovery Results (discovery_t1_abcdef.txt)",
          },
        };
      },
    },
  };

  const rBlk = { blockId: "rb-1", turnNumber: 0, rawText: "[READ]\nAGENTS.md\n[/READ]", hasReadBlock: true, channels: ["READ"] };
  const pBlk = { blockId: "pb-1", turnNumber: 0, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", isProbeBlock: true, channels: ["PROBE"] };

  const res = await SprintDiscoveryCoalescer.executeCoalescedProbe(ctrl, {
    probeBlocks: [pBlk],
    readBlocks: [rBlk],
    readPaths: ["AGENTS.md"],
    gear: "HIGH",
    probeRound: 1,
    maxRounds: 1,
    turnNumber: 0,
  });

  assert.equal(res.ok, true);
  assert.equal(readFilesCalls, 0);
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].opts.turnNumber, 1);
  assert.deepEqual(probeCalls[0].opts.readFiles, ["AGENTS.md"]);
  assert.equal(res.fileSpecs.length, 1);
  assert.equal(res.fileSpecs[0].name, "discovery_t1_abcdef.txt");
  assert.equal(readCtrl.hasAutoEvaluated("rb-1"), true);
  assert.equal(probeCtrl.hasAutoEvaluated("pb-1"), true);
});

test("test_executeCoalescedProbe_legacyFallback", async () => {
  let readCalls = 0;
  const ctrl = {
    pathScopeGetter: () => "/app/legacy_mock",
    injector: { recordUploadedFile() {}, recordAppliedHashes() {} },
    bridge: {
      async readFiles(opts) {
        readCalls += 1;
        assert.equal(opts.turnNumber, 2);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: "read_t2_111111.txt", packed: true, content: "# READ PACK\n" }],
            formatted_reply: "### [READ] (read_t2_111111.txt)",
          },
        };
      },
      async runProbe() {
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: "probe_t2_222222.txt", packed: true, content: "# PROBE PACK\n" }],
            formatted_reply: "[MED]\n### [PROBE] (probe_t2_222222.txt)",
          },
        };
      },
    },
  };

  const pBlk = { blockId: "pb-leg", turnNumber: 2, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", isProbeBlock: true };
  const rBlk = { blockId: "rb-leg", turnNumber: 2, rawText: "[READ]\nMakefile\n[/READ]", hasReadBlock: true };

  const res = await SprintDiscoveryCoalescer.executeCoalescedProbe(ctrl, {
    probeBlocks: [pBlk],
    readBlocks: [rBlk],
    readPaths: ["Makefile"],
    gear: "MED",
    turnNumber: 2,
  });

  assert.equal(res.ok, true);
  assert.equal(readCalls, 1);
  assert.equal(res.fileSpecs.length, 1, "Fallback must coalesce into strictly 1 pack");
  assert.match(res.fileSpecs[0].name, /^discovery_t2_[0-9a-f]{6}\.txt$/);
  assert.ok(res.formattedBody.includes(res.fileSpecs[0].name));
});

test("test_ownsYoloTab_planSeedManualAndIdle", () => {
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(null), false);

  const idleNormalYoloArmed = {
    yoloAutoStart: true,
    state: { status: "IDLE", autonomyMode: "yolo", plan: null, seedManifest: null },
  };
  const readTurn = {
    turnNumber: 1,
    isStreaming: false,
    captureBlocks: [{ blockId: "r1", hasReadBlock: true, allTagsClosed: true, channels: ["READ"] }],
  };
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(idleNormalYoloArmed, [readTurn]), false);

  const sprintTurn = {
    turnNumber: 1,
    isStreaming: false,
    captureBlocks: [{ blockId: "s1", hasSprintBlock: true, allTagsClosed: true, channels: ["SPRINT"] }],
  };
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(idleNormalYoloArmed, [sprintTurn]), true);

  const activeSeed = {
    state: {
      status: "DISCOVERING",
      autonomyMode: "yolo",
      plan: null,
      seedManifest: { sprint_id: "sp-seed", autonomy_mode: "yolo" },
    },
  };
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(activeSeed), true);

  const pausedYoloPlan = {
    state: {
      status: "PAUSED",
      autonomyMode: "yolo",
      plan: { sprint_id: "sp-yolo", batches: [{ id: "B1" }] },
      seedManifest: null,
    },
  };
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(pausedYoloPlan), true);

  const manualPlan = {
    state: {
      status: "PAUSED",
      autonomyMode: "yolo",
      plan: { sprint_id: "sp-manual", autonomy_mode: "manual", batches: [{ id: "B1" }] },
      seedManifest: null,
    },
  };
  assert.equal(SprintDiscoveryCoalescer.ownsYoloTab(manualPlan), false);

  for (const terminal of ["COMPLETED", "STOPPED", "HANDOFF_DONE", "HALTED_MAX_DEBUG"]) {
    assert.equal(
      SprintDiscoveryCoalescer.ownsYoloTab({
        state: { status: terminal, autonomyMode: "yolo", plan: { batches: [{ id: "B1" }] } },
      }),
      false
    );
  }
});

test("test_countConsecutiveReadTurns_dedupAndReset", () => {
  const mkReadBlk = (id, t) => ({
    blockId: id,
    turnNumber: t,
    rawText: "[READ]\nAGENTS.md\n[/READ]",
    hasReadBlock: true,
    channels: ["READ"],
  });
  const t1 = { turnNumber: 1, captureBlocks: [mkReadBlk("r1", 1)] };
  const t2 = {
    turnNumber: 2,
    captureBlocks: [
      {
        blockId: "rp2",
        turnNumber: 2,
        rawText: "[READ] Makefile\n[PROBE]\ncmd: pwd\n[/PROBE]",
        hasReadBlock: true,
        isProbeBlock: true,
        channels: ["READ", "PROBE"],
      },
    ],
  };

  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([t1], t1.captureBlocks), 1);
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([t1, t2], t2.captureBlocks), 2);
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([t1], [mkReadBlk("r2", 2)]), 2);

  const tWrite = {
    turnNumber: 3,
    captureBlocks: [{ blockId: "w3", turnNumber: 3, hasPatchBlock: true, channels: ["PATCH"] }],
  };
  const t4 = { turnNumber: 4, captureBlocks: [mkReadBlk("r4", 4)] };
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([t1, t2, tWrite]), 0);
  assert.equal(SprintDiscoveryCoalescer.countConsecutiveReadTurns([t1, t2, tWrite, t4], t4.captureBlocks), 1);
});

test("test_appendReadConvergenceNudge_twoReads", () => {
  const base = "[HIGH]\n### [READ] Workspace File Results";
  assert.equal(
    SprintDiscoveryCoalescer.appendReadConvergenceNudge(base, { consecutiveReads: 1 }),
    base
  );

  const nudgedBatch = SprintDiscoveryCoalescer.appendReadConvergenceNudge(base, {
    consecutiveReads: 2,
    inDiscovery: false,
  });
  assert.match(nudgedBatch, /CONVERGENCE NUDGE \(2 consecutive \[READ\] turns\):/);
  assert.match(nudgedBatch, /\[PATCH:\.\.\.\] or \[FILE:\.\.\.\]/);
  assert.equal(nudgedBatch.includes("\x60"), false);
  assert.equal(nudgedBatch.includes("\u2014"), false);
  assert.equal(
    SprintDiscoveryCoalescer.appendReadConvergenceNudge(nudgedBatch, { consecutiveReads: 2 }),
    nudgedBatch
  );

  const nudgedDisc = SprintDiscoveryCoalescer.appendReadConvergenceNudge(base, {
    consecutiveReads: 2,
    inDiscovery: true,
  });
  assert.match(nudgedDisc, /\[SPRINT\] \.\.\. \[\/SPRINT\] JSON manifest/);
});

test("test_resolveNextFilePadId_monotonic", () => {
  assert.equal(SprintDiscoveryCoalescer.resolveNextFilePadId(null), "F1");
  assert.equal(SprintDiscoveryCoalescer.resolveNextFilePadId({ nextFilePadId: () => "f3" }), "F3");
  assert.equal(
    SprintDiscoveryCoalescer.resolveNextFilePadId({ getLedger: () => ({ nextFilePadId: () => "F5" }) }),
    "F5"
  );
  assert.equal(
    SprintDiscoveryCoalescer.resolveNextFilePadId({ ledger: { filePads: [{ fileId: "F2" }, { fileId: "F4" }] } }),
    "F5"
  );
  assert.equal(SprintDiscoveryCoalescer.resolveNextFilePadId({ nextFilePadId: () => "F0" }), "F1");
});

test("test_executeCoalescedProbe_filePadId", async () => {
  const seenProbeIds = [];
  const seenReadIds = [];
  const ctrl = {
    pathScopeGetter: () => "/app/fpad_coalesce",
    compactionGuard: { nextFilePadId: () => "F4" },
    injector: { recordUploadedFile() {}, recordAppliedHashes() {} },
    bridge: {
      async readFiles(opts) {
        seenReadIds.push(opts.file_pad_id);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: "read_t2_111111.txt", packed: true, content: "# READ\n[WMC-FILE-PAD id=F4 file=read_t2_111111.txt: 1=aaaaaa]\n" }],
            formatted_reply: "### [READ] (read_t2_111111.txt)",
          },
        };
      },
      async runProbe(_raw, opts) {
        seenProbeIds.push(opts.file_pad_id);
        return {
          ok: true,
          data: {
            packed: true,
            file_specs: [{ name: "probe_t2_222222.txt", packed: true, content: "# PROBE\n[WMC-FILE-PAD id=F4 file=probe_t2_222222.txt: 1=bbbbbb]\n" }],
            formatted_reply: "[HIGH]\n### [PROBE] (probe_t2_222222.txt)",
          },
        };
      },
      async emailRequest() {
        return {
          ok: true,
          status: 200,
          data: { ok: true, formatted_reply: "Email line\n".repeat(1300), file_specs: [] },
        };
      },
    },
  };

  const probeRes = await SprintDiscoveryCoalescer.executeCoalescedProbe(ctrl, {
    probeBlocks: [{ blockId: "p-fp", turnNumber: 2, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", isProbeBlock: true }],
    readBlocks: [{ blockId: "r-fp", turnNumber: 2, rawText: "[READ]\nMakefile\n[/READ]", hasReadBlock: true }],
    readPaths: ["Makefile"],
    gear: "HIGH",
    turnNumber: 2,
  });
  assert.equal(probeRes.ok, true);
  assert.deepEqual(seenProbeIds, ["F4"]);
  assert.deepEqual(seenReadIds, ["F4"]);
  assert.equal(probeRes.fileSpecs[0].file_pad.file_id, "F4");
  assert.ok(probeRes.fileSpecs[0].content.includes(`[WMC-FILE-PAD id=F4 file=${probeRes.fileSpecs[0].name}:`));

  ctrl.compactionGuard = { nextFilePadId: () => "F5" };
  const emailRes = await SprintDiscoveryCoalescer.executeCoalescedEmailRead(ctrl, {
    emailReadBlocks: [{ blockId: "er-fp", turnNumber: 3, rawText: '[EMAIL_READ]\n{"query":"q"}\n[/EMAIL_READ]', channels: ["EMAIL_READ"] }],
    turnNumber: 3,
  });
  assert.equal(emailRes.ok, true);
  assert.equal(emailRes.fileSpecs[0].file_pad.file_id, "F5");
  assert.ok(emailRes.fileSpecs[0].content.includes(`[WMC-FILE-PAD id=F5 file=${emailRes.fileSpecs[0].name}:`));
});

test("test_resolveBlueprintFollowupRouting_neonSwitch", () => {
  assert.equal(
    SprintDiscoveryCoalescer.stripLeadingGearHeader("/carbon high\n### [PROBE] Results"),
    "### [PROBE] Results"
  );

  const fromCarbonRecon = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-1", kind: "impl", tier: "mechanical", model: "4 Carbon", gear: "HIGH" },
    { activeModel: "4 Carbon", prompt: "/carbon high\n### SPRINT TURN-0 DISCOVERY RESULTS" }
  );
  assert.deepEqual(
    [
      fromCarbonRecon.tier,
      fromCarbonRecon.model,
      fromCarbonRecon.gear,
      fromCarbonRecon.slashHeader,
      fromCarbonRecon.allowFamilySwitch,
      fromCarbonRecon.baselineModel,
      fromCarbonRecon.activeModel,
    ],
    ["standard", "4 Neon", "HIGH", "/neon high", true, "4 Neon", "4 Neon"]
  );
  assert.equal(fromCarbonRecon.prompt, "/neon high\n### SPRINT TURN-0 DISCOVERY RESULTS");

  const fromExplicitCarbonAttach = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-2", kind: "impl", model: "4 Carbon", gear: "HIGH" },
    { activeModel: "4 Carbon", prompt: "[HIGH]\n### SPRINT TURN-0 DISCOVERY RESULTS" }
  );
  assert.deepEqual(
    [
      fromExplicitCarbonAttach.tier,
      fromExplicitCarbonAttach.model,
      fromExplicitCarbonAttach.gear,
      fromExplicitCarbonAttach.slashHeader,
      fromExplicitCarbonAttach.allowFamilySwitch,
      fromExplicitCarbonAttach.baselineModel,
    ],
    ["standard", "4 Neon", "HIGH", "/neon high", true, "4 Neon"]
  );
  assert.equal(fromExplicitCarbonAttach.prompt, "/neon high\n### SPRINT TURN-0 DISCOVERY RESULTS");

  const fromCarbonOmittedGear = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-3", kind: "impl", model: "4 Carbon" },
    { activeModel: "4 Carbon", prompt: "### SPRINT TURN-0 DISCOVERY RESULTS" }
  );
  assert.deepEqual(
    [fromCarbonOmittedGear.model, fromCarbonOmittedGear.gear, fromCarbonOmittedGear.allowFamilySwitch, fromCarbonOmittedGear.baselineModel],
    ["4 Neon", "HIGH", true, "4 Neon"]
  );

  const reentrantNeonSlash = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-1", kind: "impl", tier: "mechanical", model: "4 Carbon", gear: "HIGH" },
    { activeModel: "4 Neon", prompt: fromCarbonRecon.prompt }
  );
  assert.deepEqual(
    [reentrantNeonSlash.tier, reentrantNeonSlash.model, reentrantNeonSlash.gear, reentrantNeonSlash.allowFamilySwitch],
    ["standard", "4 Neon", "HIGH", true]
  );

  const quotaFallback = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-Q", kind: "impl", tier: "mechanical", model: "4 Carbon", gear: "HIGH" },
    { activeModel: "4 Carbon", neonQuotaExhausted: true, prompt: "[HIGH]\nResults" }
  );
  assert.deepEqual(
    [quotaFallback.tier, quotaFallback.model, quotaFallback.gear, quotaFallback.baselineModel],
    ["frontier", "4 Carbon", "HIGH", "4 Neon"]
  );
  assert.equal(quotaFallback.prompt, "/carbon high\nResults");

  const explicitFrontier = SprintDiscoveryCoalescer.resolveBlueprintFollowupRouting(
    { sprint_id: "MC-F", kind: "impl", tier: "frontier", model: "4 Carbon", gear: "HIGH" },
    { activeModel: "4 Carbon", prompt: "[HIGH]\nProof results" }
  );
  assert.deepEqual([explicitFrontier.tier, explicitFrontier.model, explicitFrontier.gear], ["frontier", "4 Carbon", "HIGH"]);
});
