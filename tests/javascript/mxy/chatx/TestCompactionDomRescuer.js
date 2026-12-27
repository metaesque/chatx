import test from "node:test";
import assert from "node:assert/strict";
import { CompactionDomRescuer } from "../../../../lib/javascript/mxy/chatx/CompactionDomRescuer.js";
import { GemxConfig } from "../../../../lib/javascript/mxy/chatx/GemxConfig.js";

test("test_formatRescuePackName_hash", () => {
  const n1 = CompactionDomRescuer.formatRescuePackName({ chatId: "chat_abc" });
  const n2 = CompactionDomRescuer.formatRescuePackName({}, "", "@chat:chat_abc");
  assert.match(n1, /^rescue_[a-z0-9]{5}\.txt$/);
  assert.equal(n1, n2);
  const nFallback = CompactionDomRescuer.formatRescuePackName({}, "", "", "scope_x");
  assert.match(nFallback, /^rescue_[a-z0-9]{5}\.txt$/);
});

test("test_buildRescuePrompt_plan", () => {
  const withPlan = CompactionDomRescuer.buildRescuePrompt(
    4,
    5,
    { sprint_id: "KV-FPAD-ID-FIX", title: "Fix Fpad" },
    "Turn-1 Pad (T1#5)"
  );
  assert.ok(withPlan.startsWith("[HIGH]"));
  assert.ok(withPlan.includes("Turn #5 (Turn-1 Pad (T1#5))"));
  assert.ok(withPlan.includes("Turns 1..4"));
  assert.ok(withPlan.includes("Active Sprint: KV-FPAD-ID-FIX (Fix Fpad)."));

  const withoutPlan = CompactionDomRescuer.buildRescuePrompt(2, 3, null, "");
  assert.ok(withoutPlan.includes("server-side KV context eviction"));
  assert.equal(withoutPlan.includes("Active Sprint:"), false);
});

test("test_harvestIntactDomPrefix_fallback", async () => {
  const turns = [
    { turnNumber: 1, promptText: "U1", rawVisibleText: "A1" },
    { turnNumber: 2, promptText: "U2", rawVisibleText: "A2" },
    { turnNumber: 3, promptText: "U3", rawVisibleText: "COMPACTED" },
  ];
  const res = await CompactionDomRescuer.harvestIntactDomPrefix(
    { _lastSummary: { evictedSummary: "File Pack EOF" } },
    2,
    3,
    turns,
    null,
    {}
  );
  assert.equal(res.shorthand, null);
  assert.equal(res.rescuedTurns.length, 2);
  assert.deepEqual(res.quarantinedTurns, [3]);
  assert.equal(res.fallbackDigestSpec.name, "rescued_dom_turns.md");
  assert.ok(res.fallbackDigestSpec.content.includes("Turns 1..2"));
  assert.equal(res.fallbackDigestSpec.content.includes("COMPACTED"), false);
});

test("test_rescueAndHandoff_harvester", async () => {
  const archivedPayloads = [];
  const relayed = [];
  const notices = [];
  const bridge = {
    async archiveChat(payload) {
      archivedPayloads.push(payload);
      return { ok: true, shorthand: "@chat:rescued99", chatId: "rescued99" };
    },
    async packFiles({ files, packName }) {
      return { ok: true, data: { file_specs: [{ name: packName, files }] } };
    },
  };
  const harvester = {
    bridge,
    async harvestFullChat() {
      return await this.bridge.archiveChat({
        turns: [
          { turn_index: 1, prompt: "p1", response: "r1" },
          { turn_index: 2, prompt: "p2", response: "r2" },
          { turn_index: 3, prompt: "p3", response: "r3" },
        ],
      });
    },
  };
  const guard = {
    bridge,
    harvester,
    _scopePath: "/app/chat_99",
    _scopeSlug: () => "chat_99",
    _lastSummary: { compactedAtTurn: 3, evictedSummary: "Mid-Chat Turn #2" },
    hud: {
      turns: [],
      sprintController: { state: { plan: { sprint_id: "SP-1", title: "Plan", context_files: ["chatx/Makefile"] } } },
      showNotice: (msg, isErr) => notices.push({ msg, isErr }),
    },
  };

  const out = await CompactionDomRescuer.rescueAndHandoff(guard, {
    runtimeMessenger: async (msg) => {
      relayed.push(msg);
      return { ok: true };
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.shorthand, "@chat:rescued99");
  assert.equal(out.rescuedTurnCount, 2);
  assert.deepEqual(out.quarantinedTurns, [3]);
  assert.equal(archivedPayloads[0].capture_source, "gemx_compaction_rescue");
  assert.equal(archivedPayloads[0].turns.length, 2);
  assert.equal(relayed[0].type, GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW);
  assert.ok(relayed[0].fileSpecs[0].files.includes("chatx/Makefile"));
  assert.ok(relayed[0].fileSpecs[0].files.includes("@chat:rescued99"));
  assert.equal(notices.length, 1);
});
