import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SprintArchetypeHelper } from "../../../../lib/javascript/mxy/chatx/SprintArchetypeHelper.js";

const GEMX_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function makeFakeDoc() {
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: "",
      textContent: "",
      title: "",
      type: "",
      disabled: false,
      style: { cssText: "" },
      attrs: {},
      children: [],
      listeners: {},
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(ev, fn) {
        this.listeners[ev] = fn;
      },
    };
    return node;
  };
  return { createElement: makeNode };
}

test("test_resolveKind_and_createKindBadgeEl", () => {
  assert.equal(SprintArchetypeHelper.resolveKind(null), "impl");
  assert.equal(SprintArchetypeHelper.resolveKind({ kind: "DESIGN" }), "design");
  assert.equal(SprintArchetypeHelper.resolveKind({ plan: { kind: "corpus" } }), "corpus");
  assert.equal(SprintArchetypeHelper.resolveKind({ seedManifest: { kind: "audit" } }), "audit");
  assert.equal(SprintArchetypeHelper.resolveKind({ kind: "bogus" }), null);

  const doc = makeFakeDoc();
  const badge = SprintArchetypeHelper.createKindBadgeEl(doc, { kind: "design" });
  assert.equal(badge.attrs["data-sprint-kind"], "design");
  assert.equal(badge.textContent.includes("DESIGN"), true);
  assert.equal(SprintArchetypeHelper.selectSeedTemplateKey({ kind: "design" }), "sprint_design");
  assert.equal(SprintArchetypeHelper.selectSeedTemplateKey({ kind: "impl" }), "sprint_plan");
  assert.equal(SprintArchetypeHelper.isDesignBlockedForYolo({ kind: "design" }), true);
  assert.equal(SprintArchetypeHelper.isDesignBlockedForYolo({ kind: "impl" }), false);
  assert.equal(
    SprintArchetypeHelper.buildFallbackDesignPrompt("Co-design ADR").includes("P{t}.{k}"),
    true
  );
});

test("test_buildFallbackDesignPrompt_catalog", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/SprintArchetypeHelper.js"),
    "utf8"
  );
  assert.equal(src.includes("Present Trade-Off Options"), false);

  const prompt = SprintArchetypeHelper.buildFallbackDesignPrompt("Design unified PromptCatalog");
  assert.ok(prompt.startsWith("[HIGH]"));
  assert.ok(prompt.includes("P{t}.{k}"));
  assert.ok(prompt.includes("FOUR-STAGE COLLABORATIVE DESIGN WORKFLOW"));
  assert.ok(prompt.endsWith("Design unified PromptCatalog"));
  assert.equal(prompt.includes("\x60"), false);
  assert.equal(prompt.includes("\u2014"), false);

  const custom = SprintArchetypeHelper.buildFallbackDesignPrompt("Custom ADR Scope", {
    sprint_design: "[HIGH]\nCustom Design Header: {{TASK_DESCRIPTION}}",
  });
  assert.equal(custom, "[HIGH]\nCustom Design Header: Custom ADR Scope");
});

test("test_isPreSeededCorpusManifest_and_hooks", () => {
  const seedOnly = { kind: "corpus", batches: [] };
  const syntheticZero = { kind: "corpus", batches: [{ id: "0", synthetic: true }] };
  const preSeeded = {
    kind: "corpus",
    post_batch_hook: "wave_sync",
    batches: [{ id: "B1", expected_files: ["qs/data/w1.md"] }],
  };
  assert.equal(SprintArchetypeHelper.isPreSeededCorpusManifest(seedOnly), false);
  assert.equal(SprintArchetypeHelper.isPreSeededCorpusManifest(syntheticZero), false);
  assert.equal(SprintArchetypeHelper.isPreSeededCorpusManifest(preSeeded), true);
  assert.equal(SprintArchetypeHelper.isPreSeededCorpusManifest({ kind: "impl", batches: preSeeded.batches }), false);

  assert.equal(SprintArchetypeHelper.resolveBatchHook({}, preSeeded), "wave_sync");
  assert.equal(
    SprintArchetypeHelper.resolveBatchHook({ post_batch_hook: "batch_override" }, preSeeded),
    "batch_override"
  );
});

test("test_enrichParsedAttachEntry_and_seed", () => {
  const baseRes = {
    ok: true,
    directive: { target: "new", auto_send: true, files: ["AGENTS.md"], prompt: "Design" },
    error: null,
  };
  const desRaw = JSON.stringify({
    target: "new",
    kind: "design",
    auto_send: true,
    autonomy_mode: "yolo",
    post_batch_hook: "adr_hook",
    files: ["AGENTS.md"],
    prompt: "Design",
  });
  const enriched = SprintArchetypeHelper.enrichParsedAttachEntry(desRaw, baseRes);
  assert.equal(enriched.ok, true);
  assert.equal(enriched.directive.kind, "design");
  assert.equal(enriched.directive.auto_send, false);
  assert.equal(enriched.directive.autonomy_mode, "manual");
  assert.equal(enriched.directive.post_batch_hook, "adr_hook");

  const badKind = SprintArchetypeHelper.enrichParsedAttachEntry(
    JSON.stringify({ kind: "invalid" }),
    baseRes
  );
  assert.equal(badKind.ok, false);
  assert.equal(badKind.error.includes("kind"), true);

  const seedState = SprintArchetypeHelper.enrichDiscoverySeedState(
    {
      autonomyMode: "yolo",
      yoloAutoStart: true,
      seedManifest: { sprint_id: "D-1", data_only: false },
    },
    enriched.directive
  );
  assert.equal(seedState.kind, "design");
  assert.equal(seedState.autonomyMode, "manual");
  assert.equal(seedState.yoloAutoStart, false);
  assert.equal(seedState.seedManifest.kind, "design");
  assert.equal(seedState.seedManifest.autonomy_mode, "manual");
  assert.equal(seedState.seedManifest.post_batch_hook, "adr_hook");
});

test("test_extractDesignDecisions_and_drawer", () => {
  const turnsOpen = [
    {
      turnNumber: 1,
      responseText: [
        "### Open Design Questions",
        "- **P1.1**: Use SQLite or JSONL for corpus wave index?",
        "- **P1.2**: Keep hook synchronous or backgrounded?",
      ].join("\n"),
    },
  ];
  const d1 = SprintArchetypeHelper.extractDesignDecisions(turnsOpen);
  assert.equal(d1.open.length, 2);
  assert.equal(d1.locked.length, 0);
  assert.equal(d1.allLocked, false);

  const doc = makeFakeDoc();
  const panelOpen = SprintArchetypeHelper.renderDesignDecisionsSection(
    doc,
    { kind: "design", sprint_id: "ADR-9-DES", title: "Corpus Hook Design", target_projects: ["tasks"] },
    turnsOpen
  );
  const openBtn = panelOpen.children[panelOpen.children.length - 1];
  assert.equal(openBtn.disabled, true);

  const turnsLocked = [
    ...turnsOpen,
    {
      turnNumber: 2,
      responseText: [
        "### Locked Design Decisions",
        "- **P1.1**: LOCKED - Use JSONL sidecar with atomic rename.",
        "- **P1.2**: RESOLVED - Synchronous POST /corpus-hook returning s_update.",
        "- **[D310]**: Persist post_batch_hook on BatchSpec.",
      ].join("\n"),
    },
  ];
  let spawnedSeed = null;
  const panelLocked = SprintArchetypeHelper.renderDesignDecisionsSection(
    doc,
    {
      kind: "design",
      sprint_id: "ADR-9-DES",
      title: "Corpus Hook Design",
      target_projects: ["tasks", "chatx"],
      context_files: ["AGENTS.md"],
    },
    turnsLocked,
    (seed) => {
      spawnedSeed = seed;
    }
  );
  const lockedBtn = panelLocked.children[panelLocked.children.length - 1];
  assert.equal(lockedBtn.disabled, false);
  assert.equal(lockedBtn.textContent, SprintArchetypeHelper.SPAWN_IMPL_BUTTON_LABEL);
  lockedBtn.listeners.click();
  assert.equal(spawnedSeed.kind, "impl");
  assert.equal(spawnedSeed.sprint_id, "ADR-9-IMPL");
  assert.deepEqual(spawnedSeed.target_projects, ["tasks", "chatx"]);
  assert.equal(spawnedSeed.objective.includes("P1.1"), true);
});

test("test_invokePostBatchHook_structured", async () => {
  const skipped = await SprintArchetypeHelper.invokePostBatchHook(null, {});
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);

  let sentRoute = "";
  let sentBody = null;
  const fakeBridge = {
    async _request(method, route, body) {
      sentRoute = `${method} ${route}`;
      sentBody = body;
      return {
        ok: true,
        data: {
          ok: true,
          s_update: { op: "append", batches: [] },
          written_files: ["qs/data/index.json"],
          detail: "Wave indexed",
        },
      };
    },
  };
  const res = await SprintArchetypeHelper.invokePostBatchHook(fakeBridge, {
    post_batch_hook: "wave_index",
    sprint_id: "CORP-1",
    batch_id: "W1",
    verified_files: ["qs/data/w1.md"],
  });
  assert.equal(sentRoute, "POST /corpus-hook");
  assert.equal(sentBody.hook, "wave_index");
  assert.equal(res.ok, true);
  assert.equal(res.skipped, false);
  assert.deepEqual(res.written_files, ["qs/data/index.json"]);
  assert.equal(res.s_update.op, "append");
  assert.equal(res.detail, "Wave indexed");
});

test("test_selectReconTemplateKey_stage0", () => {
  assert.equal(SprintArchetypeHelper.selectReconTemplateKey(null), "sprint_recon");
  assert.equal(SprintArchetypeHelper.selectReconTemplateKey({ kind: "impl" }), "sprint_recon");
  assert.equal(SprintArchetypeHelper.selectReconTemplateKey({ kind: "design" }), "sprint_design");

  assert.equal(SprintArchetypeHelper.selectSeedTemplateKey({ kind: "impl" }), "sprint_plan");
  assert.equal(SprintArchetypeHelper.selectSeedTemplateKey({ kind: "design" }), "sprint_design");
  assert.equal(
    SprintArchetypeHelper.selectSeedTemplateKey({ kind: "impl", start_sprint_discovery: true }),
    "sprint_recon"
  );
  assert.equal(
    SprintArchetypeHelper.selectSeedTemplateKey({ kind: "impl" }, { stage0Discovery: true }),
    "sprint_recon"
  );
  assert.equal(
    SprintArchetypeHelper.selectSeedTemplateKey({ kind: "impl", objective: "Localize targets" }),
    "sprint_recon"
  );
  assert.equal(
    SprintArchetypeHelper.selectSeedTemplateKey({ kind: "design", start_sprint_discovery: true }),
    "sprint_design"
  );

  const reconPath = path.resolve(GEMX_ROOT, "../config/prompts/sprint_recon.md");
  const reconTxt = fs.readFileSync(reconPath, "utf8");
  assert.ok(Buffer.byteLength(reconTxt, "utf8") <= 1600);
  assert.equal(reconTxt.includes("{{TASK_DESCRIPTION}}"), true);
});
