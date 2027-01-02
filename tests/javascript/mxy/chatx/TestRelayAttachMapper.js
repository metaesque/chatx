import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { BackgroundComposerRelay } from "../../../../lib/javascript/mxy/chatx/BackgroundComposerRelay.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";
import { RelayAttachMapper } from "../../../../lib/javascript/mxy/chatx/RelayAttachMapper.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

test("test_isNewChatTarget", () => {
  assert.equal(RelayAttachMapper.isNewChatTarget({ target: "window" }), true);
  assert.equal(RelayAttachMapper.isNewChatTarget({ target: "new" }), true);
  assert.equal(RelayAttachMapper.isNewChatTarget({ window_dock: "right" }), true);
  assert.equal(
    RelayAttachMapper.isNewChatTarget({ target: "current", window_dock: "right" }),
    false
  );
  assert.equal(RelayAttachMapper.isNewChatTarget({ target: "current" }), false);
});

test("test_resolveWindowSpawn_right", () => {
  const win = RelayAttachMapper.resolveWindowSpawn({
    target: "window",
    spawn_mode: "right_docked_window",
    window_bounds: { left: 1128, top: 0, width: 582 },
  });
  assert.equal(win.wantRightWindow, true);
  assert.equal(win.target, "window");
  assert.equal(win.spawnMode, "right_docked_window");
  assert.deepEqual(win.windowBounds, { left: 1128, top: 0, width: 582 });

  const legacyDock = RelayAttachMapper.resolveWindowSpawn({
    target: "new",
    window_dock: "right",
  });
  assert.equal(legacyDock.wantRightWindow, true);
  assert.equal(legacyDock.target, "window");
  assert.equal(legacyDock.spawnMode, "right_docked_window");
});

test("test_resolveWindowSpawn_same", () => {
  const same = RelayAttachMapper.resolveWindowSpawn({
    target: "new",
    spawn_mode: "same_window_tab",
    window_hints: { dock: "same_window", new_window: false },
  });
  assert.equal(same.wantRightWindow, false);
  assert.equal(same.explicitSame, true);
  assert.equal(same.target, "new");
  assert.equal(same.spawnMode, "same_window_tab");

  const plain = RelayAttachMapper.resolveWindowSpawn({ target: "new" });
  assert.equal(plain.wantRightWindow, false);
  assert.equal(plain.spawnMode, undefined);
});

test("test_buildAttachRequest_recon", () => {
  const seedState = {
    seedManifest: { sprint_id: "FAST-1", tier: "mechanical", model: "4 Carbon" },
    autonomyMode: "yolo",
    maxDiscoveryTurns: 1,
    gear: "MED",
  };
  const msg = RelayAttachMapper.buildAttachRequest(
    {
      target: "window",
      spawn_mode: "right_docked_window",
      tier: "mechanical",
      model: "4 Carbon",
      model_slug: "4-carbon",
      allow_family_switch: true,
      start_sprint_discovery: true,
      seed_discovery_state: seedState,
      focus_browser: false,
    },
    {
      gear: "MED",
      shouldSend: true,
      fileSpecs: [{ name: "fast_1.txt", content: "# Pack" }],
      packName: "fast_1.txt",
      prompt: "/carbon med\nRecon prompt",
      sprintId: "FAST-1",
    }
  );
  assert.equal(msg.type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);
  assert.equal(msg.target, "window");
  assert.equal(msg.spawnMode, "right_docked_window");
  assert.equal(msg.gear, "MED");
  assert.equal(msg.tier, "mechanical");
  assert.equal(msg.model, "4 Carbon");
  assert.equal(msg.modelSlug, "4-carbon");
  assert.equal(msg.allowFamilySwitch, true);
  assert.equal(msg.warmupTurn1, false);
  assert.equal(msg.startSprintDiscovery, true);
  assert.equal(msg.sprintId, "FAST-1");

  const msgOptIn = RelayAttachMapper.buildAttachRequest(
    { target: "new", warmup_turn1: true },
    { gear: "MED", shouldSend: true, fileSpecs: [], packName: "p.txt", prompt: "Hi" }
  );
  assert.equal(msgOptIn.warmupTurn1, true);

  const msgNonBool = RelayAttachMapper.buildAttachRequest(
    { target: "new", warmup_turn1: "true" },
    { gear: "MED", shouldSend: false, fileSpecs: [], packName: "p.txt", prompt: "Hi" }
  );
  assert.equal(msgNonBool.warmupTurn1, false);
});

test("test_flow_relayRightWindow", async () => {
  const attachCalls = [];
  const receipts = [];
  const relay = new BackgroundComposerRelay({
    chromeApi: {
      tabs: {
        async query() {
          return [{ id: 31, windowId: 2, active: true, url: "https://gemini.google.com/app/mc" }];
        },
      },
    },
    bridgeClient: {
      async composerQueue(opts) {
        if (opts.action === "peek") {
          return { ok: true, data: { summary: { pending_count: 1, claimed_count: 0 } } };
        }
        if (opts.action === "claim") {
          return {
            ok: true,
            data: {
              item: {
                item_id: "cmp-win-1",
                mode: "send",
                should_send: true,
                target: "window",
                spawn_mode: "right_docked_window",
                gear: "MED",
                tier: "mechanical",
                model: "4 Carbon",
                model_slug: "4-carbon",
                allow_family_switch: true,
                sprint_id: "P26-WIN",
                start_sprint_discovery: true,
                pack_name: "p26_win.txt",
                prompt: "/carbon med\nFast Turn-1 Recon",
                file_specs: [],
              },
            },
          };
        }
        if (opts.action === "receipt") receipts.push(opts);
        return { ok: true, data: { ok: true } };
      },
    },
    executeAttachFn: async (msg) => {
      attachCalls.push(msg);
      return { ok: true, tabId: 99, staged: true, sent: true };
    },
  });

  const out = await relay.pollOnce();
  assert.equal(out.ok, true);
  assert.equal(attachCalls.length, 1);
  assert.equal(attachCalls[0].target, "window");
  assert.equal(attachCalls[0].spawnMode, "right_docked_window");
  assert.equal(attachCalls[0].tier, "mechanical");
  assert.equal(attachCalls[0].model, "4 Carbon");
  assert.equal(attachCalls[0].allowFamilySwitch, true);
  assert.equal(attachCalls[0].warmupTurn1, false);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].tabId, 99);
  assert.equal(receipts[0].sent, true);
});

test("test_flow_hygiene", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const leaf of ["RelayAttachMapper.js", "BackgroundComposerRelay.js"]) {
    const modPath = path.resolve(here, "../../../../lib/javascript/mxy/chatx", leaf);
    const src = fs.readFileSync(modPath, "utf8");
    assert.deepEqual(findJsDocViolationsInSource(src, leaf), []);
    const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
    const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
    assert.deepEqual(ServiceWorkerImportVerifier.inspectSourceImports(src, leaf)[violKey], []);
  }
});
