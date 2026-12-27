import test from "node:test";
import assert from "node:assert/strict";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { ProbeCardController } from "../../../../lib/javascript/mxy/chatx/ProbeCardController.js";
import { ReadCardController } from "../../../../lib/javascript/mxy/chatx/ReadCardController.js";

const F5 = "\x60".repeat(5);

class MemSessionStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

test("test_evaluateAutoProbe_probeOutputPack", async () => {
  const probePackContent =
    "# METACLAW PROBE OUTPUT PACK\n# Steps     : 1 executed (14,200 reply bytes)\n" +
    "[WMC-FILE-PAD id=F2 file=probe_output_pack.txt: 1=aa11bb 2=cc22dd]\n";
  const probePackSpec = {
    name: "probe_output_pack.txt", rel_path: "tasks/data/.packs/probe_output_pack.txt",
    packed: true, bytes: 14410, lines: 290, sha256_12: "aabbccddeeff", content: probePackContent,
    file_pad: { file_id: "F2", file_name: "probe_output_pack.txt", slots: { "1": "aa11bb" } },
  };
  const readPackSpec = {
    name: "read_slices_pack.txt", rel_path: "tasks/data/.packs/read_slices_pack.txt",
    packed: true, bytes: 13100, lines: 240, sha256_12: "112233445566",
    content: "# METACLAW READ SLICES PACK\n[WMC-FILE-PAD id=F1 file=read_slices_pack.txt: 1=998877]\n",
  };
  const guardSpecs = [], stagedCalls = [], sentCalls = [], uploaded = [], seenProbeIds = [], seenReadIds = [];
  let nextFpadNum = 2;

  const ctrl = new ProbeCardController({
    sessionStore: null,
    pathScope: "/app/chat_p29",
    compactionGuard: {
      nextFilePadId() { return `F${nextFpadNum}`; },
      ingestFileSpecs(specs) { guardSpecs.push(...specs); nextFpadNum += 1; },
    },
    bridge: {
      async readFiles(opts) {
        seenReadIds.push(opts.file_pad_id);
        return {
          ok: true, status: 200,
          data: { packed: true, file_specs: [readPackSpec], formatted_reply: "### [READ] Packed Slice Summary (read_slices_pack.txt)" },
        };
      },
      async runProbe(_raw, opts) {
        seenProbeIds.push(opts.file_pad_id);
        return {
          ok: true, status: 200,
          data: {
            packed: true, sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", returncode: 0 }],
            file_specs: [probePackSpec],
            formatted_reply: "[MED]\n### [PROBE] Execution Results (packed into probe_output_pack.txt)",
          },
        };
      },
    },
    injector: {
      recordUploadedFile(rec) { uploaded.push(rec); },
      recordAppliedHashes() {},
      async stageSpecsInComposer(specs, promptText) { stagedCalls.push({ specs, promptText }); },
    },
    runtimeMessenger: async (msg) => { sentCalls.push(msg); return { ok: true, sent: true }; },
  });

  const probeOnlyBlk = { blockId: "probe-pack-stage", turnNumber: 1, rawText: "[PROBE]\ncmd: git log -n 50\n[/PROBE]", allTagsClosed: true };
  const rStage = await ctrl.evaluateAutoProbe(probeOnlyBlk, [{ turnNumber: 1 }], null, { gearTag: "[MED]" });
  assert.equal(rStage.ok, true);
  assert.equal(stagedCalls.length, 1);
  assert.deepEqual(stagedCalls[0].specs.map((s) => s.name), ["probe_output_pack.txt"]);
  assert.equal(guardSpecs.length, 1);
  assert.equal(guardSpecs[0].name, "probe_output_pack.txt");
  assert.equal(uploaded.length, 1);
  assert.equal(seenProbeIds[0], "F2");

  const combinedBlk = { blockId: "probe-and-read-pack-send", turnNumber: 0, rawText: "[READ] AGENTS.md\n[PROBE]\ncmd: git log -n 50\n[/PROBE]", allTagsClosed: true };
  const rSend = await ctrl.evaluateAutoProbe(combinedBlk, [{ turnNumber: 0 }], null, { autoSend: true, gearTag: "[MED]" });
  assert.equal(rSend.ok, true);
  assert.equal(rSend.sent, true);
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].fileSpecs.length, 1, "Fallback sibling READ + PROBE must never stage > 1 pack");
  assert.deepEqual(seenProbeIds, ["F2", "F3"]);
  assert.deepEqual(seenReadIds, ["F3"]);
  const discSpec = sentCalls[0].fileSpecs[0];
  assert.match(discSpec.name, /^discovery_t1_[0-9a-f]{6}\.txt$/);
  assert.match(discSpec.content, /# METACLAW DISCOVERY PACK/);
  assert.match(discSpec.content, /# METACLAW READ SLICES PACK/);
  assert.match(discSpec.content, /# METACLAW PROBE OUTPUT PACK/);
  assert.ok(discSpec.content.includes(`[WMC-FILE-PAD id=F3 file=${discSpec.name}:`));
  assert.equal(discSpec.file_pad.file_id, "F3");
  assert.equal(sentCalls[0].prompt.includes("read_slices_pack.txt"), false);
  assert.equal(sentCalls[0].prompt.includes("probe_output_pack.txt"), false);
  assert.ok(sentCalls[0].prompt.includes(discSpec.name));
  assert.equal(guardSpecs.at(-1).name, discSpec.name);
});

test("test_evaluateAutoProbe_coalescedSinglePack", async () => {
  let readFilesCalls = 0;
  const probeReqOpts = [], appliedHashes = [], stagedPayloads = [];
  const discoverySpec = {
    name: "discovery_t1_a1b2c3.txt", rel_path: "tasks/data/.packs/discovery_t1_a1b2c3.txt",
    packed: true, bytes: 18400, lines: 390, sha256_12: "deadbeef1234",
    content: "# METACLAW DISCOVERY PACK\nslice+probe\n[WMC-FILE-PAD id=F1 file=discovery_t1_a1b2c3.txt: 1=ab12cd]\n",
    manifest_files: [{ rel_path: "tasks/lib/python/mxy/tasks/Mod.py", sha256_12: "cafebabe0011", is_slice: true }],
    file_pad: { file_id: "F1", file_name: "discovery_t1_a1b2c3.txt", slots: { "1": "ab12cd" } },
  };
  const ctrl = new ProbeCardController({
    sessionStore: null,
    pathScope: "/app/chat_recon_t1",
    bridge: {
      async readFiles() { readFilesCalls += 1; return { ok: true, status: 200, data: { formatted_reply: "should be skipped" } }; },
      async runProbe(_raw, opts) {
        probeReqOpts.push(opts);
        return {
          ok: true, status: 200,
          data: {
            coalesced_read: true, packed: true, sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", raw: "git status -sb", returncode: 0 }],
            read_files: [{ rel_path: "tasks/lib/python/mxy/tasks/Mod.py", exists: true, is_slice: true, sha256_12: "cafebabe0011" }],
            file_specs: [discoverySpec],
            formatted_reply: "[HIGH]\n### [READ] + [PROBE] Discovery Results (packed into discovery_t1_a1b2c3.txt)",
          },
        };
      },
    },
    injector: {
      recordUploadedFile() {},
      recordAppliedHashes(map) { appliedHashes.push(map); },
      async stageSpecsInComposer(specs, promptText) { stagedPayloads.push({ specs, promptText }); },
    },
  });

  const reconBlk = {
    blockId: "recon-turn0", turnNumber: 0,
    rawText: "[READ]\ntasks/lib/python/mxy/tasks/Mod.py#Mod.run\n[/READ]\n[PROBE]\ncmd: git status -sb\n[/PROBE]",
    allTagsClosed: true,
  };
  assert.equal(ctrl.ensureCardState(reconBlk, [{ turnNumber: 0 }]).turnNumber, 1);

  const autoRes = await ctrl.evaluateAutoProbe(reconBlk, [{ turnNumber: 0 }]);
  assert.equal(autoRes.ok, true);
  assert.equal(readFilesCalls, 0, "coalesced_read=true must skip duplicate /read-files call");
  assert.equal(probeReqOpts[0].turnNumber, 1, "turnNumber=0 must clamp >= 1");
  assert.equal(probeReqOpts[0].chatScope, "/app/chat_recon_t1");
  assert.equal(probeReqOpts[0].file_pad_id, "F1");
  assert.equal(stagedPayloads.length, 1);
  assert.equal(stagedPayloads[0].specs.length, 1);
  assert.equal(stagedPayloads[0].specs[0].name, "discovery_t1_a1b2c3.txt");

  const manualRes = await ctrl.runInteractiveProbe(
    { ...reconBlk, blockId: "recon-manual-neg", turnNumber: -2 },
    [{ turnNumber: -2 }],
    { bridgeOnline: true, compactionGuard: { nextFilePadId: () => "F4" } }
  );
  assert.equal(manualRes.ok, true);
  assert.equal(readFilesCalls, 0);
  assert.equal(probeReqOpts[1].turnNumber, 1);
  assert.equal(probeReqOpts[1].file_pad_id, "F4");
  assert.equal(stagedPayloads[1].specs.length, 1);
});

test("test_evaluateAutoProbe_turnReadMutex", async () => {
  const store = new MemSessionStorage();
  let readEndpointCalls = 0;
  const probeCalls = [];
  const stagedPayloads = [];
  const discoverySpec = {
    name: "discovery_t1_77aa88.txt",
    rel_path: "tasks/data/.packs/discovery_t1_77aa88.txt",
    packed: true,
    bytes: 19200,
    lines: 410,
    sha256_12: "77aa8899bbcc",
    content: "# METACLAW DISCOVERY PACK\n[WMC-FILE-PAD id=F1 file=discovery_t1_77aa88.txt: 1=112233]\n",
    file_pad: { file_id: "F1", file_name: "discovery_t1_77aa88.txt", slots: { "1": "112233" } },
  };

  const sharedBridge = {
    async readFiles() {
      readEndpointCalls += 1;
      return { ok: true, status: 200, data: { formatted_reply: "unexpected separate read" } };
    },
    async runProbe(_raw, opts) {
      probeCalls.push(opts);
      return {
        ok: true,
        status: 200,
        data: {
          coalesced_read: true,
          packed: true,
          sandbox_mode: "macos-seatbelt-ro",
          results: [{ index: 1, kind: "CMD", raw: "pwd", returncode: 0 }],
          file_specs: [discoverySpec],
          formatted_reply: "[HIGH]\n### [READ] + [PROBE] Discovery Results (packed into discovery_t1_77aa88.txt)",
        },
      };
    },
  };
  const sharedInjector = {
    recordUploadedFile() {},
    recordAppliedHashes() {},
    async stageSpecsInComposer(specs, promptText) {
      stagedPayloads.push({ specs, promptText });
    },
  };

  const readCtrl = new ReadCardController({
    sessionStore: store,
    pathScope: "/app/chat_mutex",
    bridge: sharedBridge,
    injector: sharedInjector,
  });
  const probeCtrl = new ProbeCardController({
    sessionStore: store,
    pathScope: "/app/chat_mutex",
    bridge: sharedBridge,
    injector: sharedInjector,
    readController: readCtrl,
  });

  const rawRead = "[READ]\nAGENTS.md\nchatx/bin/check_chatx.js#main\n[/READ]";
  const blkRead = {
    blockId: "split-read-0",
    turnNumber: 0,
    rawText: rawRead,
    ...GemxConfig.inspectCapturePayload(rawRead),
  };
  const rawProbe = "[PROBE]\ncmd: pwd\n[/PROBE]";
  const blkProbe = {
    blockId: "split-probe-0",
    turnNumber: 0,
    rawText: rawProbe,
    ...GemxConfig.inspectCapturePayload(rawProbe),
  };
  const turn = { turnNumber: 0, isStreaming: false, captureBlocks: [blkRead, blkProbe] };

  assert.equal(readCtrl.shouldAutoEvaluateBlock(turn, blkRead, true, true, false), false);

  const autoRes = await probeCtrl.evaluateAutoProbe(blkProbe, [turn]);
  assert.equal(autoRes.ok, true);
  assert.equal(readEndpointCalls, 0);
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].turnNumber, 1);
  assert.deepEqual(probeCalls[0].readFiles, [
    "AGENTS.md",
    "chatx/bin/check_chatx.js#main",
  ]);
  assert.equal(stagedPayloads.length, 1, "Must stage strictly one coalesced pack");
  assert.equal(stagedPayloads[0].specs.length, 1);
  assert.equal(stagedPayloads[0].specs[0].name, "discovery_t1_77aa88.txt");
  assert.equal(readCtrl.hasAutoEvaluated("split-read-0"), true);
  assert.equal(readCtrl.ensureCardState(blkRead).primaryAction.dimmed, true);
  assert.equal(readCtrl.ensureCardState(blkRead).primaryAction.label, "Re-read & Stage");

  const blkRead2 = {
    blockId: "split-read-3",
    turnNumber: 3,
    rawText: "[READ] tasks/Makefile",
    ...GemxConfig.inspectCapturePayload("[READ] tasks/Makefile"),
  };
  const blkProbe2 = {
    blockId: "split-probe-3",
    turnNumber: 3,
    rawText: rawProbe,
    ...GemxConfig.inspectCapturePayload(rawProbe),
  };
  const turn3 = { turnNumber: 3, isStreaming: false, captureBlocks: [blkRead2, blkProbe2] };
  const intRes = await probeCtrl.runInteractiveProbe(blkProbe2, [turn3], { bridgeOnline: true });
  assert.equal(intRes.ok, true);
  assert.equal(probeCalls[1].turnNumber, 3);
  assert.deepEqual(probeCalls[1].readFiles, ["tasks/Makefile"]);
  assert.equal(readCtrl.hasAutoEvaluated("split-read-3"), true);
});

test("test_handleWorkbenchCopyEvent_verbatim", () => {
  const mkNode = (tag) => {
    const listeners = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      textContent: "",
      value: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      parentElement: null,
      set innerHTML(v) { if (v === "") this.children = []; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      dispatch(ev, payload) { for (const fn of listeners[ev] || []) fn(payload); },
      appendChild(ch) { ch.parentNode = this; ch.parentElement = this; this.children.push(ch); return ch; },
    };
    return node;
  };

  const ctrl = new ProbeCardController({ sessionStore: null });
  const block = {
    blockId: "copy-probe-1",
    turnNumber: 2,
    rawText: "[PROBE]\ncwd: chatx\ncmd: git status -sb\ncmd: node --check bin/check_chatx.js\n[/PROBE]",
    allTagsClosed: true,
  };
  ctrl.ensureCardState(block, [{ turnNumber: 2 }]);

  const panel = mkNode("div");
  const row1 = mkNode("div");
  row1.setAttribute("data-probe-step-row", "1");
  const cmd1 = mkNode("code");
  cmd1.setAttribute("data-probe-cmd-index", "1");
  cmd1.textContent = "git status -sb";
  row1.appendChild(cmd1);

  const row2 = mkNode("div");
  row2.setAttribute("data-probe-step-row", "2");
  const cmd2 = mkNode("input");
  cmd2.setAttribute("data-probe-cmd-index", "2");
  cmd2.value = "node --check bin/check_chatx.js";
  row2.appendChild(cmd2);
  panel.appendChild(row1);
  panel.appendChild(row2);

  let copiedPlain = "";
  let prevented = false;
  const mockDoc = {
    getSelection: () => ({
      isCollapsed: false,
      anchorNode: row1,
      focusNode: row2,
      toString: () => "#1 AUTO SAFE\n#2 REVIEW & APPROVE",
    }),
  };
  const handled = ctrl.handleWorkbenchCopyEvent(
    {
      clipboardData: {
        setData(mime, val) {
          if (mime === "text/plain") copiedPlain = val;
        },
      },
      preventDefault() {
        prevented = true;
      },
    },
    panel,
    "copy-probe-1",
    mockDoc
  );

  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.match(copiedPlain, /git status -sb/);
  assert.match(copiedPlain, /node --check bin\/check_chatx\.js/);
});

test("ProbeCardController.lexProbeBlock unwraps { lineNo, text } envelope objects without '[object Object]' coercion", () => {
  const raw = [
    F5 + "text",
    "[READ] chatx/lib/javascript/mxy/chatx/ProbeCardController.js#ProbeCardController.lexProbeBlock",
    "[READ:tasks/lib/python/mxy/tasks/ProbeBlockLexer.py#ProbeBlockLexer.lex_block]",
    "[PROBE]",
    "# H1: Verify envelope object unwrapping",
    "cwd: gemx",
    "cmd: git status -sb",
    "[/PROBE]",
    F5,
  ].join("\n");

  const env = ProbeCardController._extractProbeEnvelopeLines(raw);
  assert.equal(env.ok, true);
  assert.equal(env.lines.length, 3);
  assert.equal(typeof env.lines[0], "object");
  assert.equal(env.lines[0].lineNo, 5);
  assert.equal(env.lines[0].text, "# H1: Verify envelope object unwrapping");

  const lexFromRaw = ProbeCardController.lexProbeBlock(raw);
  assert.equal(lexFromRaw.ok, true);
  assert.equal(JSON.stringify(lexFromRaw).includes("[object Object]"), false);

  const lexFromEnvelope = ProbeCardController.lexProbeBlock([
    { lineNo: 10, text: "# H2: Direct { lineNo, text } envelope input" },
    { lineNo: 11, text: "cmd: pwd" },
  ]);
  assert.equal(lexFromEnvelope.ok, true);
  assert.equal(JSON.stringify(lexFromEnvelope).includes("[object Object]"), false);
  assert.deepEqual(lexFromEnvelope.entries, [
    { kind: "HYPOTHESIS", text: "H2: Direct { lineNo, text } envelope input", line: 10 },
    { kind: "CMD", text: "pwd", line: 11 },
  ]);

  assert.deepEqual(ProbeCardController.extractSiblingReadPaths(raw), [
    "chatx/lib/javascript/mxy/chatx/ProbeCardController.js#ProbeCardController.lexProbeBlock",
    "tasks/lib/python/mxy/tasks/ProbeBlockLexer.py#ProbeBlockLexer.lex_block",
  ]);
});

test("ProbeCardController.stripProbeTags isolates [PROBE], strips [READ] paths, and parses hypothesis: lines", () => {
  const combinedCapture = [
    F5 + "text",
    "[READ]",
    "core/lib/javascript/mxy/core/chromex/GeminiPageRuntime.js#GeminiPageRuntime.executeInMainWorld",
    "tasks/lib/python/mxy/tasks/HodoBridgeHandler.py#HodoBridgeHandler.execute_ingest",
    "chatx/lib/javascript/mxy/chatx/SprintController.js#SprintController.resumeSprint",
    "[/READ]",
    "",
    "[PROBE]",
    "# H1: Verify listening port",
    "hypothesis: Confirm hypothesis: header is never treated as a CMD step",
    "cwd: gemx",
    "cmd: git status -sb",
    "[/PROBE]",
    F5,
  ].join("\n");

  const stripped = ProbeCardController.stripProbeTags(combinedCapture);
  assert.equal(stripped.includes("GeminiPageRuntime.js"), false);
  assert.equal(stripped.includes("[READ]"), false);
  assert.equal(stripped.includes("[object Object]"), false);

  const parsed = ProbeCardController.parseProbeBlockText(combinedCapture);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.cwdRel, "gemx");
  assert.equal(parsed.siblingReadPaths.length, 3);
  assert.deepEqual(parsed.hypotheses, [
    "H1: Verify listening port",
    "Confirm hypothesis: header is never treated as a CMD step",
  ]);
  assert.equal(parsed.steps.length, 1);
  assert.deepEqual(parsed.steps[0], {
    index: 1,
    kind: "CMD",
    raw: "git status -sb",
    tier: "PENDING_CHECK",
  });
});

test("ProbeCardController joins backslash continuations, enforces MAX_STEPS=24, merges [READ] slices, surfaces non-OK /read-files errors, and syncs SPA pathScope", async () => {
  assert.equal(ProbeCardController.MAX_STEPS, 24);
  assert.equal(ProbeCardController.MAX_STEPS, GemxConfig.PROBE.MAX_STEPS);

  const collapsed = ProbeCardController.collapseCommandContinuations(
    "rg -n \\\n  --glob '*.js' \\\n  ensureThinkingLevelOnly chatx/lib"
  );
  assert.equal(collapsed, "rg -n --glob '*.js' ensureThinkingLevelOnly chatx/lib");

  const readLines = Array.from({ length: 10 }, (_, i) => `todo/mod_${i}.py`).join("\n");
  const twentyFourCmds = Array.from({ length: 24 }, (_, i) => `cmd: ls -d step_${i + 1}`).join("\n");
  const mixed24 = `[READ]\n${readLines}\n[/READ]\n[PROBE]\n${twentyFourCmds}\n[/PROBE]`;
  const parsed24 = ProbeCardController.parseProbeBlockText(mixed24);
  assert.equal(parsed24.siblingReadPaths.length, 10);
  assert.equal(parsed24.steps.length, 24);
  assert.equal(parsed24.exceedsMaxSteps, false);

  const raw25 = `[PROBE]\n${twentyFourCmds}\ncmd: pwd\n[/PROBE]`;
  const parsed25 = ProbeCardController.parseProbeBlockText(raw25);
  assert.equal(parsed25.steps.length, 25);
  assert.equal(parsed25.exceedsMaxSteps, true);
  assert.match(parsed25.stepCountError, /25 steps \(maximum 24 per turn\)/);

  const stagedCombined = [];
  let readMode = "ok";
  const store = new MemSessionStorage();
  const ctrlMix = new ProbeCardController({
    sessionStore: store,
    pathScope: "/app",
    bridge: {
      async readFiles(opts) {
        if (readMode === "http_error") {
          return { ok: false, status: 400, data: { error: "Path outside workspace root: ../secret.txt" } };
        }
        if (readMode === "throw") throw new Error("Connection reset reading slice");
        return { ok: true, status: 200, data: { formatted_reply: `### [READ] (${opts.files.length} files)\nSlice data` } };
      },
      async runProbe() {
        return {
          ok: true,
          status: 200,
          data: {
            results: [{ index: 1, kind: "CMD", returncode: 0 }],
            formatted_reply: "[HIGH]\n### `[PROBE]` Execution Results\nProbe data",
          },
        };
      },
    },
    injector: {
      async stageRetryPromptInComposer(txt) {
        stagedCombined.push(txt);
      },
    },
  });

  const mixBlk = { blockId: "mix-rp-1", turnNumber: 1, rawText: "[READ] AGENTS.md\n[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  const mixRes = await ctrlMix.evaluateAutoProbe(mixBlk, [{ turnNumber: 1 }]);
  assert.equal(mixRes.ok, true);
  assert.match(stagedCombined[0], /^\[HIGH\]\n### \[READ\] \(1 files\)/);
  assert.match(stagedCombined[0], /### `\[PROBE\]` Execution Results/);

  assert.equal(ctrlMix.syncPathScope("/app/chat_slug1"), true);
  assert.equal(ctrlMix.hasAutoEvaluated("mix-rp-1"), true);

  assert.equal(ctrlMix.syncPathScope("/app/chat_slug2"), true);
  assert.equal(ctrlMix.hasAutoEvaluated("mix-rp-1"), false);
  assert.equal(ctrlMix.cardStates.size, 0);

  readMode = "http_error";
  const errReadBlk = { blockId: "mix-rp-err", turnNumber: 1, rawText: "[READ] ../secret.txt\n[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  const errReadRes = await ctrlMix.evaluateAutoProbe(errReadBlk, [{ turnNumber: 1 }]);
  assert.equal(errReadRes.ok, true);
  assert.match(stagedCombined[1], /^\[HIGH\]\n### `\[READ\]` Request Error\n- Path outside workspace root/);
  assert.match(stagedCombined[1], /### `\[PROBE\]` Execution Results/);

  readMode = "throw";
  const throwReadBlk = { blockId: "mix-rp-throw", turnNumber: 1, rawText: "[READ] AGENTS.md\n[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  await ctrlMix.runInteractiveProbe(throwReadBlk, [{ turnNumber: 1 }], { bridgeOnline: true });
  assert.match(stagedCombined[2], /Connection reset reading slice/);
  assert.match(stagedCombined[2], /### `\[PROBE\]` Execution Results/);
});

test("ProbeCardController parses multi-line quoted python3 -c as one step and fails closed on bare lines, unclosed quotes, or heredocs", async () => {
  const multilineBlock = [
    "[PROBE]",
    "# H1: Multi-line python3 -c stays one atomic CMD step",
    "cwd: todo",
    'cmd: python3 -c "',
    "import pathlib",
    "items = ['a', 'b']",
    'escaped = \\"quoted\\"',
    "for item in items:",
    "    print(item, escaped)",
    '"',
    "ask: Does the drawer render \\",
    "  live sub-rows?",
    "[/PROBE]",
  ].join("\n");

  const parsedMl = ProbeCardController.parseProbeBlockText(multilineBlock);
  assert.equal(parsedMl.ok, true);
  assert.equal(parsedMl.steps.length, 2);
  assert.equal(parsedMl.steps[0].kind, "CMD");
  assert.match(parsedMl.steps[0].raw, /^python3 -c "/);
  assert.equal(parsedMl.steps[1].kind, "ASK");
  assert.equal(parsedMl.steps[1].raw, "Does the drawer render live sub-rows?");

  let bridgeCalls = 0;
  const ctrl = new ProbeCardController({
    sessionStore: null,
    bridge: {
      async runProbe() {
        bridgeCalls += 1;
        return { ok: true, status: 200, data: { formatted_reply: "should not run" } };
      },
    },
  });

  for (const [idx, badRaw] of [
    "[PROBE]\ncmd: git status -sb\nls -la\n[/PROBE]",
    "[PROBE]\nask: Uncontinued line 1\n  bare line 2\n[/PROBE]",
    '[PROBE]\ncmd: python3 -c "\nprint(1)\n[/PROBE]',
    "[PROBE]\ncmd: python3 - << 'PY'\nprint(1)\nPY\n[/PROBE]",
  ].entries()) {
    const pBad = ProbeCardController.parseProbeBlockText(badRaw);
    assert.equal(pBad.ok, false);
    const blk = { blockId: `bad-${idx}`, turnNumber: 1, rawText: badRaw, allTagsClosed: true };
    assert.equal(ctrl.shouldAutoEvaluateBlock({ turnNumber: 1, isStreaming: false }, blk, true, true, false), false);
    assert.equal((await ctrl.evaluateAutoProbe(blk, [{ turnNumber: 1 }])).ok, false);
    assert.equal((await ctrl.runInteractiveProbe(blk, [{ turnNumber: 1 }], { bridgeOnline: true })).ok, false);
  }
  assert.equal(bridgeCalls, 0);
});

test("ProbeCardController enforces 1-round default auto cap, pauses on 422, and dispatches autoSend=true with quota halt", async () => {
  const store = new MemSessionStorage(), stagedTexts = [];
  let probeCalls = 0, simulateQuotaHalt = false, sprintRunning = false;
  const turns = [
    { turnNumber: 1, promptText: "Normal turn", captureBlocks: [] },
    { turnNumber: 2, promptText: "Bug report", captureBlocks: [{ isProbeBlock: true, channels: ["PROBE"] }] },
    { turnNumber: 3, promptText: "### `[PROBE]` Execution Results", captureBlocks: [{ isProbeBlock: true, channels: ["PROBE"] }] },
  ];
  const ctrl = new ProbeCardController({
    sessionStore: store, pathScope: "/app/chat_p1",
    sprintController: { isRunning: () => sprintRunning },
    bridge: {
      async runProbe(raw, opts) {
        if (!opts.allowNonAllowlist && raw.includes("python3 -c")) return { ok: false, status: 422, data: { requires_interaction: true, overall_tier: "APPROVAL_REQUIRED" } };
        probeCalls++;
        return { ok: true, status: 200, data: { sandbox_mode: "macos-seatbelt-ro", results: [{ index: 1, kind: "CMD", returncode: 0, duration_ms: 12 }], formatted_reply: `[HIGH]\n### \`[PROBE]\` Execution Results (round: \`${opts.probeRound}/${opts.maxRounds}\`)` } };
      },
    },
    injector: { async stageRetryPromptInComposer(txt) { stagedTexts.push(txt); } },
    runtimeMessenger: async () => simulateQuotaHalt
      ? { ok: false, sent: false, statusCode: GemxConfig.PICKER_STATUS.QUOTA_DOWNGRADED, quotaDowngraded: true, activeSummary: "2.5 Flash-Lite" }
      : { ok: true, sent: true },
  });

  const blk1 = { blockId: "t2-b1-abc", turnNumber: 2, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true };
  assert.equal((await ctrl.evaluateAutoProbe(blk1, turns.slice(0, 2))).autoStaged, true);
  assert.match(stagedTexts[0], /round: `1\/5`/);
  assert.equal(new ProbeCardController({ sessionStore: store, pathScope: "/app/chat_p1" }).hasAutoEvaluated("t2-b1-abc"), true);

  const blkRound2 = { blockId: "t3-b1-idle2", turnNumber: 3, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true };
  assert.equal((await ctrl.evaluateAutoProbe(blkRound2, turns)).autoStaged, true);
  assert.match(stagedTexts[1], /round: `2\/5`/);
  assert.equal((await ctrl.evaluateAutoProbe({ blockId: "t7-b1-cap", turnNumber: 7, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true }, turns, null, { probeRound: 6 })).capPaused, true);
  assert.equal(probeCalls, 2);

  sprintRunning = true;
  assert.equal((await ctrl.evaluateAutoProbe({ blockId: "t3-b1-sprint-cap", turnNumber: 3, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true }, turns)).capPaused, true);
  assert.equal(probeCalls, 2);
  sprintRunning = false;

  const block422 = { blockId: "t1-422", turnNumber: 1, rawText: '[PROBE]\ncmd: python3 -c "print(10)"\n[/PROBE]', allTagsClosed: true };
  assert.equal((await ctrl.evaluateAutoProbe(block422, [{ turnNumber: 1 }])).awaitingInput, true);
  assert.equal((await ctrl.runInteractiveProbe(block422, [{ turnNumber: 1 }], { bridgeOnline: true, autoSend: true })).sent, true);

  simulateQuotaHalt = true;
  const rQuota = await ctrl.evaluateAutoProbe({ blockId: "t2-quota", turnNumber: 2, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true }, [{ turnNumber: 2 }], null, { autoSend: true });
  assert.deepEqual([rQuota.ok, rQuota.quotaDowngraded], [false, true]);
});

test("test_evaluateAutoProbe_siblingReadPack", async () => {
  const packContent =
    "# METACLAW READ SLICES PACK\n# Manifest  :\n" +
    "  - tasks/lib/python/mxy/tasks/BigMod.py | 420 lines | 16,400 B | sha256:abcdef123456\n" +
    "[WMC-FILE-PAD id=F1 file=read_slices_pack.txt: 1=111111 2=222222]\n";
  const packSpec = {
    name: "read_slices_pack.txt",
    upload_name: "read_slices_pack.txt",
    packed: true,
    bytes: 16480,
    lines: 425,
    sha256_12: "998877665544",
    content: packContent,
    manifest_files: [{ rel_path: "tasks/lib/python/mxy/tasks/BigMod.py", sha256_12: "abcdef123456" }],
  };

  const stagedSpecsCalls = [];
  const retryOnlyCalls = [];
  const uploadedRecords = [];
  const appliedHashes = [];
  const ingestedGuardSpecs = [];
  const messengerCalls = [];
  const completedEvents = [];

  const ctrl = new ProbeCardController({
    sessionStore: null,
    compactionGuard: {
      ingestFileSpecs(specs) {
        ingestedGuardSpecs.push(...specs);
      },
    },
    bridge: {
      async readFiles() {
        return {
          ok: true,
          status: 200,
          data: {
            packed: true,
            files: [{ exists: true, rel_path: "tasks/lib/python/mxy/tasks/BigMod.py", sha256_12: "abcdef123456" }],
            file_specs: [packSpec],
            formatted_reply: "### [READ] Workspace File Results (1 requested — packed into read_slices_pack.txt)",
          },
        };
      },
      async runProbe() {
        return {
          ok: true,
          status: 200,
          data: {
            sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", returncode: 0 }],
            formatted_reply: "[HIGH]\n### `[PROBE]` Execution Results\nProbe ok",
          },
        };
      },
    },
    injector: {
      recordUploadedFile(rec) {
        uploadedRecords.push(rec);
      },
      recordAppliedHashes(map) {
        appliedHashes.push(map);
      },
      async stageSpecsInComposer(specs, promptText) {
        stagedSpecsCalls.push({ specs, promptText });
      },
      async stageRetryPromptInComposer(promptText) {
        retryOnlyCalls.push(promptText);
      },
    },
    runtimeMessenger: async (msg) => {
      messengerCalls.push(msg);
      return { ok: true, sent: true };
    },
    onProbeCompleted: (ev) => completedEvents.push(ev),
  });

  const blockStage = {
    blockId: "b1b-auto-stage",
    turnNumber: 1,
    rawText: "[READ] tasks/lib/python/mxy/tasks/BigMod.py\n[PROBE]\ncmd: git status -sb\n[/PROBE]",
    allTagsClosed: true,
  };
  const resStage = await ctrl.evaluateAutoProbe(blockStage, [{ turnNumber: 1 }]);
  assert.equal(resStage.ok, true);
  assert.equal(resStage.autoStaged, true);
  assert.equal(retryOnlyCalls.length, 0, "Must use stageSpecsInComposer instead of dropping >= 12 KB file_specs");
  assert.equal(stagedSpecsCalls.length, 1);
  assert.equal(stagedSpecsCalls[0].specs.length, 1);
  assert.equal(stagedSpecsCalls[0].specs[0].name, "read_slices_pack.txt");
  assert.match(stagedSpecsCalls[0].promptText, /^\[HIGH\]\n### \[READ\] Workspace File Results/);
  assert.equal(uploadedRecords.length, 1);
  assert.equal(ingestedGuardSpecs.length, 1);
  assert.deepEqual(appliedHashes[0], { "tasks/lib/python/mxy/tasks/BigMod.py": "abcdef123456" });

  const blockSend = {
    blockId: "b1b-auto-send",
    turnNumber: 1,
    rawText: "[READ] tasks/lib/python/mxy/tasks/BigMod.py\n[PROBE]\ncmd: git status -sb\n[/PROBE]",
    allTagsClosed: true,
  };
  const resSend = await ctrl.evaluateAutoProbe(blockSend, [{ turnNumber: 1 }], null, { autoSend: true });
  assert.equal(resSend.ok, true);
  assert.equal(resSend.autoSent, true);
  assert.equal(messengerCalls.length, 1);
  assert.equal(messengerCalls[0].type, GemxConfig.MSG.STAGE_AND_SEND_IN_TAB);
  assert.equal(messengerCalls[0].gear, "HIGH");
  assert.equal(messengerCalls[0].fileSpecs.length, 1);
  assert.equal(messengerCalls[0].fileSpecs[0].name, "read_slices_pack.txt");
  assert.equal(completedEvents.at(-1).fileSpecs.length, 1);
});

test("test_runInteractiveProbe_siblingReadPack", async () => {
  const packSpec = {
    name: "read_slices_pack.txt",
    upload_name: "read_slices_pack.txt",
    packed: true,
    bytes: 14200,
    lines: 310,
    sha256_12: "123456abcdef",
    content: "# METACLAW READ SLICES PACK\n",
    manifest_files: [{ rel_path: "chatx/lib/javascript/mxy/chatx/GemxHudView.js", sha256_12: "fedcba654321" }],
  };

  const stagedInteractive = [];
  const sentInteractive = [];
  const autoSendHookCalls = [];

  const ctrl = new ProbeCardController({
    sessionStore: null,
    bridge: {
      async readFiles() {
        return {
          ok: true,
          status: 200,
          data: {
            packed: true,
            file_specs: [packSpec],
            formatted_reply: "### [READ] Packed Slice Summary",
          },
        };
      },
      async runProbe() {
        return {
          ok: true,
          status: 200,
          data: {
            sandbox_mode: "macos-seatbelt-ro",
            results: [{ index: 1, kind: "CMD", returncode: 0 }],
            formatted_reply: "[HIGH]\n### `[PROBE]` Execution Results\nInteractive ok",
          },
        };
      },
    },
    injector: {
      recordUploadedFile() {},
      recordAppliedHashes() {},
      async stageSpecsInComposer(specs, promptText) {
        stagedInteractive.push({ specs, promptText });
      },
    },
    runtimeMessenger: async (msg) => {
      sentInteractive.push(msg);
      return { ok: true, sent: true };
    },
  });

  const block = {
    blockId: "b1b-interactive-1",
    turnNumber: 1,
    rawText: "[READ] chatx/lib/javascript/mxy/chatx/GemxHudView.js#GemxHudView.mount\n[PROBE]\ncmd: pwd\n[/PROBE]",
    allTagsClosed: true,
  };

  const stageRes = await ctrl.runInteractiveProbe(block, [{ turnNumber: 1 }], { bridgeOnline: true, autoSend: false });
  assert.equal(stageRes.ok, true);
  assert.equal(stageRes.sent, false);
  assert.equal(stagedInteractive.length, 1);
  assert.equal(stagedInteractive[0].specs.length, 1);
  assert.equal(stagedInteractive[0].specs[0].name, "read_slices_pack.txt");

  const sendRes = await ctrl.runInteractiveProbe(block, [{ turnNumber: 1 }], { bridgeOnline: true, autoSend: true });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.sent, true);
  assert.equal(sentInteractive.length, 1);
  assert.equal(sentInteractive[0].fileSpecs.length, 1);
  assert.equal(sentInteractive[0].fileSpecs[0].name, "read_slices_pack.txt");

  const hookRes = await ctrl.runInteractiveProbe(block, [{ turnNumber: 1 }], {
    bridgeOnline: true,
    autoSend: true,
    onAutoSendReply: async (reply, gear, specs) => {
      autoSendHookCalls.push({ reply, gear, specs });
      return { ok: true, sent: true };
    },
  });
  assert.equal(hookRes.ok, true);
  assert.equal(autoSendHookCalls.length, 1);
  assert.equal(autoSendHookCalls[0].specs.length, 1);
});

test("test_renderErrorBanner_and_selectionDefer", async () => {
  const seenProbeOpts = [], seenReadOpts = [];
  const ctrl = new ProbeCardController({
    sessionStore: null,
    bridge: {
      async readFiles(opts) { seenReadOpts.push(opts); return { ok: true, status: 200, data: { formatted_reply: "### [READ] ok" } }; },
      async runProbe(_raw, opts) { seenProbeOpts.push(opts); return { ok: false, status: 500, error: "Sandbox probe exited 1" }; },
    },
  });

  const block = { blockId: "prb-sel-1", turnNumber: 6, rawText: "[READ] AGENTS.md\n[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  await ctrl.evaluateAutoProbe(block, [{ turnNumber: 6 }]);
  assert.equal(seenProbeOpts[0].turnNumber, 6);

  ctrl.bridge.runProbe = async (_r, opts) => {
    seenProbeOpts.push(opts);
    return { ok: true, status: 200, data: { results: [], formatted_reply: "[HIGH]\n### `[PROBE]` ok" } };
  };
  await ctrl.runInteractiveProbe(block, [{ turnNumber: 6 }], { bridgeOnline: true });
  assert.equal(seenProbeOpts[1].turnNumber, 6);
  assert.equal(seenReadOpts[0].turnNumber, 6);

  const badBlk = { blockId: "prb-err-banner", turnNumber: 7, rawText: "[PROBE]\nunprefixed invalid line\n[/PROBE]", allTagsClosed: true };
  ctrl.ensureCardState(badBlk, [{ turnNumber: 7 }]);

  const mkNode = (tag) => {
    const listeners = {};
    return {
      tagName: tag.toUpperCase(), textContent: "", style: {}, attrs: {}, children: [], parentNode: null, parentElement: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
      appendChild(c) { c.parentNode = this; c.parentElement = this; this.children.push(c); return c; },
      contains(o) { for (let x = o; x; x = x.parentNode) if (x === this) return true; return false; },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      click() { for (const fn of listeners.click || []) fn({ stopPropagation() {} }); },
    };
  };

  let copiedErr = "", errBanner = null;
  const mockDoc = {
    createElement: (t) => mkNode(t),
    getSelection: () => ({ isCollapsed: false, anchorNode: errBanner?.children[0] || null, focusNode: errBanner?.children[0] || null, toString: () => "Unprefixed" }),
  };
  errBanner = ctrl.renderErrorBanner(mockDoc, "prb-err-banner", {
    flashMs: 0,
    nav: { clipboard: { async writeText(v) { copiedErr = v; } } },
  });
  assert.ok(errBanner);
  assert.equal(ctrl.shouldDeferCardRebuild(errBanner, null, mockDoc), true);
  errBanner.children[1].click();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(copiedErr, /Unprefixed or invalid line/);
});

test("test_runInteractiveProbe_offlineGemclawServe", async () => {
  const ctrl = new ProbeCardController({ sessionStore: null, bridge: null });
  const blk = { blockId: "prb-offline-1", turnNumber: 1, rawText: "[PROBE]\ncmd: git status -sb\n[/PROBE]", allTagsClosed: true };
  assert.equal((await ctrl.evaluateAutoProbe(blk, [{ turnNumber: 1 }])).autoStaged, false);
  assert.match(ctrl.ensureCardState(blk).badgeText, /make gemclaw-serve/);
  const intRes = await ctrl.runInteractiveProbe(blk, [{ turnNumber: 1 }], { bridgeOnline: false });
  assert.deepEqual([intRes.ok, intRes.offline], [false, true]);
  assert.match(ctrl.ensureCardState(blk).badgeText, /make gemclaw-serve/);
});

test("test_setDraftAutoSend_stageVsSendLabels", async () => {
  const stagedPayloads = [], sentMessages = [];
  const ctrl = new ProbeCardController({
    sessionStore: null,
    bridge: { async runProbe() { return { ok: true, status: 200, data: { sandbox_mode: "macos-seatbelt-ro", results: [{ index: 1, kind: "CMD", returncode: 0 }], formatted_reply: "[HIGH]\n### [PROBE] Stage-First Check" } }; } },
    injector: { async stageRetryPromptInComposer(txt) { stagedPayloads.push(txt); } },
    runtimeMessenger: async (msg) => { sentMessages.push(msg); return { ok: true, sent: true }; },
  });
  const block = { blockId: "prb-stage-first-1", turnNumber: 2, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  const st = ctrl.ensureCardState(block, [{ turnNumber: 2 }]);
  assert.deepEqual([st.draftAutoSend, st.primaryAction.label, st.primaryAction.dimmed], [false, "Run & Stage", false]);
  ctrl.setDraftAutoSend(block.blockId, true);
  assert.deepEqual([st.draftAutoSend, st.primaryAction.label, ctrl.ensureCardState(block, [{ turnNumber: 2 }]).primaryAction.label], [true, "Run & Send", "Run & Send"]);
  const sendRes = await ctrl.runInteractiveProbe(block, [{ turnNumber: 2 }], { bridgeOnline: true });
  assert.deepEqual([sendRes.ok && sendRes.sent, sentMessages.length, stagedPayloads.length, st.primaryAction.label, st.primaryAction.dimmed], [true, 1, 0, "Re-run & Send", true]);
  ctrl.setDraftAutoSend(block.blockId, false);
  assert.deepEqual([st.draftAutoSend, st.primaryAction.label], [false, "Re-run & Stage"]);
  const stageRes = await ctrl.runInteractiveProbe(block, [{ turnNumber: 2 }], { bridgeOnline: true });
  assert.deepEqual([stageRes.ok && !stageRes.sent, stagedPayloads.length, st.status], [true, 1, "STAGED_MANUAL"]);
});

test("test_renderFollowupDirective_promptCatalog", () => {
  const r1 = ProbeCardController.renderFollowupDirective(1, 3);
  assert.match(r1, /Next Step \(Track B Scientific Gate - Round 1\/3/);
  assert.equal(r1.includes("\x60"), false);

  const cap = ProbeCardController.renderFollowupDirective(2, 2);
  assert.match(cap, /Probe Round Cap Reached \(2\/2 - Converge Now\):/);
  assert.equal(cap.includes("\x60"), false);

  const custom = ProbeCardController.renderFollowupDirective(1, 2, {
    probe_followup: "Custom Followup {{PROBE_ROUND}} of {{MAX_ROUNDS}}",
  });
  assert.equal(custom, "Custom Followup 1 of 2");

  const offlineReply = ProbeCardController.formatOfflineAskOnlyReply({
    cwdRel: "gemx",
    steps: [{ index: 1, kind: "ASK", raw: "Verify HUD badge?" }],
    humanResponses: { 1: "Green badge visible." },
    probeRound: 1,
    maxRounds: 1,
  });
  assert.match(offlineReply, /Green badge visible\./);
  assert.match(offlineReply, /Probe Round Cap Reached \(1\/1 - Converge Now\):/);
});

test("test_shouldAutoEvaluateBlock_yoloGuard", async () => {
  const relayed = [];
  const sprintCtrl = { yoloAutoStart: true, state: { status: "RUNNING", autonomyMode: "yolo", plan: { sprint_id: "sp-yolo-prb", batches: [{ id: "B1" }] }, seedManifest: null } };
  const ctrl = new ProbeCardController({
    sessionStore: null, sprintController: sprintCtrl,
    bridge: { async runProbe() { return { ok: true, status: 200, data: { sandbox_mode: "macos-seatbelt-ro", results: [{ index: 1, kind: "CMD", returncode: 0 }], formatted_reply: "[HIGH]\n### [PROBE] YOLO Auto-Send Check" } }; } },
    runtimeMessenger: async (msg) => { relayed.push(msg); return { ok: true, baseline: { userCount: 3, modelCount: 3 } }; },
  });
  const block = { blockId: "prb-yolo-guard-1", turnNumber: 1, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  const turn = { turnNumber: 1, isStreaming: false, captureBlocks: [block] };
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), false, "Active YOLO sprint must block standalone autoSend=false ProbeCardController theft");
  sprintCtrl.state.plan = null; sprintCtrl.state.seedManifest = { sprint_id: "sp-seed-prb", autonomy_mode: "yolo" }; sprintCtrl.state.status = "DISCOVERING";
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), false);
  sprintCtrl.state.seedManifest = null; sprintCtrl.state.status = "IDLE";
  assert.equal(ctrl.shouldAutoEvaluateBlock(turn, block, true, true, false), true);
  const sendRes = await ctrl.evaluateAutoProbe(block, [turn], null, { autoSend: true, gearTag: "[HIGH]" });
  assert.deepEqual([sendRes.ok, sendRes.sent, sendRes.autoSent, relayed.length, relayed[0].shouldSend, ctrl.ensureCardState(block, [turn]).status], [true, true, true, 1, true, "SENT_AUTO"]);
  assert.deepEqual(sendRes.baseline, { userCount: 3, modelCount: 3 });
});

test("test_runInteractiveProbe_failOpen", async () => {
  const notices = [];
  let relayReply = { ok: true, sent: true, failOpenUnverified: true, pickerWarning: "Warning: [HIGH] picker unverified [pillText='4 Carbon', menuFound=false, activeSlot=1]" };
  const ctrl = new ProbeCardController({
    sessionStore: null,
    bridge: { async runProbe() { return { ok: true, status: 200, data: { sandbox_mode: "macos-seatbelt-ro", results: [{ index: 1, kind: "CMD", returncode: 0 }], formatted_reply: "[HIGH]\n### [PROBE] Fail-Open Check" } }; } },
    runtimeMessenger: async () => relayReply,
  });
  const blk = { blockId: "prb-fo-1", turnNumber: 1, rawText: "[PROBE]\ncmd: pwd\n[/PROBE]", allTagsClosed: true };
  const okRes = await ctrl.runInteractiveProbe(blk, [{ turnNumber: 1 }], { bridgeOnline: true, autoSend: true, gearTag: "[HIGH]" }, (m, isErr) => notices.push({ m, isErr }));
  assert.deepEqual([okRes.ok, okRes.sent, okRes.failOpenUnverified, ctrl.ensureCardState(blk).status], [true, true, true, "SENT_MANUAL"]);
  assert.deepEqual([notices.length, notices[0].isErr, notices[0].m.includes("activeSlot=1")], [1, false, true]);

  relayReply = { ok: false, sent: false, statusCode: "QUOTA_DOWNGRADED", quotaDowngraded: true, activeSummary: "Flash", error: "Quota wall" };
  const qRes = await ctrl.runInteractiveProbe(blk, [{ turnNumber: 1 }], { bridgeOnline: true, autoSend: true, gearTag: "[HIGH]" });
  assert.deepEqual([qRes.ok, qRes.sent, ctrl.ensureCardState(blk).status], [false, false, "QUOTA_HALT"]);
});
