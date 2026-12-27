import { PromptCatalog } from "../core/prompts/PromptCatalog.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const KIND_BADGE_SPECS = Object.freeze({
  impl: Object.freeze({
    kind: "impl",
    label: "IMPL",
    icon: "🛠️",
    fg: "#93c5fd",
    bg: "rgba(59,130,246,0.16)",
    border: "rgba(96,165,250,0.42)",
    title: "Implementation sprint archetype (kind=impl)",
  }),
  design: Object.freeze({
    kind: "design",
    label: "DESIGN",
    icon: "🧭",
    fg: "#f9a8d4",
    bg: "rgba(236,72,153,0.16)",
    border: "rgba(244,114,182,0.45)",
    title: "Collaborative design sprint archetype (kind=design, manual autonomy)",
  }),
  corpus: Object.freeze({
    kind: "corpus",
    label: "CORPUS",
    icon: "📚",
    fg: "#6ee7b7",
    bg: "rgba(16,185,129,0.16)",
    border: "rgba(52,211,153,0.45)",
    title: "Pre-seeded data/corpus sprint archetype (kind=corpus)",
  }),
  audit: Object.freeze({
    kind: "audit",
    label: "AUDIT",
    icon: "🔎",
    fg: "#fcd34d",
    bg: "rgba(245,158,11,0.16)",
    border: "rgba(251,191,36,0.45)",
    title: "Verification and audit sprint archetype (kind=audit)",
  }),
});

const DESIGN_LOCK_MARKER_RE = /\b(?:LOCKED|RESOLVED|DECIDED|CHOSEN|ACCEPTED)\b|✅/i;
const DESIGN_LINE_DECISION_RE =
  /^(?:[-*+]\s+|\d+\.\s+|#{2,4}\s+)?(?:\*\*)?(?:\[(D\d+|P\d+\.\d+)\]|(P\d+\.\d+)|(D\d+))(?:\*\*)?\s*(?:[-:—)]|\s)\s*(.+)$/i;

/** Provides sprint archetype badges, design decision drawer helpers, and corpus-hook seams. */
export class SprintArchetypeHelper {
  static SPAWN_IMPL_BUTTON_LABEL = "🚀 Spawn Implementation Sprint";

  /** Normalizes a sprint kind token to impl, design, corpus, or audit (or fallback). */
  static resolveKind(specOrState = null, fallback = "impl") {
    if (typeof specOrState === "string") {
      return SprintPlanReducer.normalizeKind(specOrState, fallback);
    }
    const obj = specOrState && typeof specOrState === "object" ? specOrState : {};
    const raw =
      obj.kind ??
      obj.plan?.kind ??
      obj.seedManifest?.kind ??
      obj.manifest?.kind ??
      obj.seed?.kind ??
      obj.sprint_seed?.kind ??
      obj.sprintSeed?.kind;
    if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
    return SprintPlanReducer.normalizeKind(raw, null);
  }

  /** Returns compact UI badge metadata {kind, label, icon, fg, bg, border, title} for kind. */
  static describeKindBadge(specOrKind = null) {
    const kind = SprintArchetypeHelper.resolveKind(specOrKind, "impl") || "impl";
    return KIND_BADGE_SPECS[kind] || KIND_BADGE_SPECS.impl;
  }

  /** Builds a styled compact kind badge span element using doc.createElement. */
  static createKindBadgeEl(doc, specOrKind = null) {
    if (!doc || typeof doc.createElement !== "function") return null;
    const meta = SprintArchetypeHelper.describeKindBadge(specOrKind);
    const el = doc.createElement("span");
    el.className = `gx-kind-badge gx-kind-${meta.kind}`;
    if (typeof el.setAttribute === "function") el.setAttribute("data-sprint-kind", meta.kind);
    el.textContent = `${meta.icon} ${meta.label}`;
    el.title = meta.title;
    el.style.cssText =
      `display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:999px;` +
      `font-size:10px;font-weight:700;letter-spacing:0.03em;color:${meta.fg};` +
      `background:${meta.bg};border:1px solid ${meta.border};vertical-align:middle;`;
    return el;
  }

  /** Selects canonical prompt key ('sprint_design', 'sprint_recon', or 'sprint_plan'). */
  static selectSeedTemplateKey(specOrKind = null, opts = null) {
    if (SprintArchetypeHelper.resolveKind(specOrKind, "impl") === "design") {
      return "sprint_design";
    }
    const obj = specOrKind && typeof specOrKind === "object" ? specOrKind : null;
    const isRecon = Boolean(
      opts?.isRecon ||
        opts?.stage0Discovery ||
        obj?.isRecon ||
        obj?.stage0Discovery ||
        obj?.start_sprint_discovery ||
        obj?.startSprintDiscovery ||
        obj?.seedManifest ||
        obj?.sprint_seed ||
        obj?.sprintSeed ||
        (obj?.objective && !Array.isArray(obj.batches))
    );
    return isRecon ? "sprint_recon" : "sprint_plan";
  }

  /** Selects the lean Turn-1 Recon template key ('sprint_design' for design, else 'sprint_recon'). */
  static selectReconTemplateKey(specOrKind = null) {
    return SprintArchetypeHelper.resolveKind(specOrKind, "impl") === "design"
      ? "sprint_design"
      : "sprint_recon";
  }

  /** Renders collaborative design sprint prompt via PromptCatalog. */
  static buildFallbackDesignPrompt(taskDescription = "", customTemplates = null) {
    const cleanTask = String(taskDescription || "").trim();
    const rawCustom =
      typeof customTemplates?.sprint_design === "string"
        ? customTemplates.sprint_design.trim()
        : "";
    const customOpt = rawCustom ? { sprint_design: rawCustom } : null;
    return PromptCatalog.render(
      "sprint_design",
      { TASK_DESCRIPTION: cleanTask },
      { customTemplates: customOpt, strict: false }
    ).trim();
  }

  /** Returns true when specOrState represents a collaborative kind==='design' workflow. */
  static isDesignBlockedForYolo(specOrState = null) {
    return SprintArchetypeHelper.resolveKind(specOrState, "impl") === "design";
  }

  /** Returns true when manifest is a pre-seeded kind==='corpus' batch plan bypassing discovery/tests. */
  static isPreSeededCorpusManifest(specOrPlan = null) {
    if (!specOrPlan || typeof specOrPlan !== "object") return false;
    if (SprintArchetypeHelper.resolveKind(specOrPlan, "impl") !== "corpus") return false;
    const batches = Array.isArray(specOrPlan.batches)
      ? specOrPlan.batches.filter((b) => b && !b.synthetic && String(b.id) !== "0")
      : [];
    return batches.length > 0;
  }

  /** Resolves effective validated post_batch_hook slug for a batch or enclosing plan, or null. */
  static resolveBatchHook(batch = null, plan = null) {
    const raw = batch?.post_batch_hook ?? plan?.post_batch_hook ?? null;
    return SprintPlanReducer.normalizePostBatchHook(raw);
  }

  /** Enriches a parsed [ATTACH] result with validated kind, post_batch_hook, and design locks. */
  static enrichParsedAttachEntry(rawJson = "", parsedRes = {}) {
    if (!parsedRes || !parsedRes.ok || !parsedRes.directive) return parsedRes;
    let rawObj = null;
    if (rawJson && typeof rawJson === "object") {
      rawObj = rawJson;
    } else if (typeof rawJson === "string" && rawJson.trim()) {
      try {
        const cleaned = rawJson.trim().replace(/^`{3,}[a-z0-9_-]*\n([\s\S]*?)\n`{3,}$/i, "$1");
        rawObj = JSON.parse(cleaned);
      } catch (_) {}
    }
    if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) {
      return { ...parsedRes, directive: { ...parsedRes.directive, kind: "impl" } };
    }
    const kind = SprintPlanReducer.normalizeKind(rawObj.kind, "impl");
    if (!kind) {
      return {
        ok: false,
        directive: null,
        error: `Invalid [ATTACH] kind ${JSON.stringify(rawObj.kind)}; expected 'impl', 'design', 'corpus', or 'audit'.`,
      };
    }
    let hook = null;
    if (rawObj.post_batch_hook !== undefined && rawObj.post_batch_hook !== null) {
      hook = SprintPlanReducer.normalizePostBatchHook(rawObj.post_batch_hook);
      if (!hook) {
        return {
          ok: false,
          directive: null,
          error: `Invalid [ATTACH] post_batch_hook ${JSON.stringify(rawObj.post_batch_hook)}; expected [a-z][a-z0-9_]{1,31}.`,
        };
      }
    }
    let autonomy = null;
    if (rawObj.autonomy_mode !== undefined && rawObj.autonomy_mode !== null) {
      autonomy = SprintPlanReducer.normalizeAutonomyMode(rawObj.autonomy_mode, null);
      if (!autonomy) {
        return {
          ok: false,
          directive: null,
          error: `Invalid [ATTACH] autonomy_mode ${JSON.stringify(rawObj.autonomy_mode)}; expected 'yolo' or 'manual'.`,
        };
      }
    }
    const directive = { ...parsedRes.directive, kind };
    if (kind === "design") {
      directive.auto_send = false;
      directive.autonomy_mode = "manual";
    } else if (autonomy) {
      directive.autonomy_mode = autonomy;
    }
    if (kind === "corpus" && rawObj.data_only === undefined && rawObj.dataOnly === undefined) {
      directive.data_only = true;
    }
    if (hook) directive.post_batch_hook = hook;
    return { ...parsedRes, ok: true, directive, error: null };
  }

  /** Applies kind, design manual autonomy, corpus defaults, and post_batch_hook onto a discovery seed state. */
  static enrichDiscoverySeedState(seedState = {}, directive = {}) {
    const rawSeed =
      directive?.sprint_seed && typeof directive.sprint_seed === "object"
        ? directive.sprint_seed
        : directive?.sprintSeed && typeof directive.sprintSeed === "object"
        ? directive.sprintSeed
        : {};
    const kind =
      SprintPlanReducer.normalizeKind(rawSeed.kind ?? directive?.kind, "impl") || "impl";
    const hook = SprintPlanReducer.normalizePostBatchHook(
      rawSeed.post_batch_hook ?? directive?.post_batch_hook
    );
    const prevSeed = seedState?.seedManifest && typeof seedState.seedManifest === "object"
      ? seedState.seedManifest
      : {};
    const autonomyMode = kind === "design" ? "manual" : seedState.autonomyMode || "yolo";
    const hasExplicitDo =
      typeof rawSeed.data_only === "boolean" ||
      typeof rawSeed.dataOnly === "boolean" ||
      typeof directive?.data_only === "boolean" ||
      typeof directive?.dataOnly === "boolean";
    const dataOnly = hasExplicitDo ? Boolean(prevSeed.data_only) : kind === "corpus" || Boolean(prevSeed.data_only);
    const seedManifest = {
      ...prevSeed,
      kind,
      autonomy_mode: autonomyMode,
      data_only: dataOnly,
      ...(hook ? { post_batch_hook: hook } : {}),
    };
    return {
      ...seedState,
      kind,
      autonomyMode,
      yoloAutoStart: kind === "design" ? false : Boolean(seedState.yoloAutoStart),
      seedManifest,
    };
  }

  /** Extracts Open P{t}.{k} questions vs. Locked Design Decisions across conversation turns. */
  static extractDesignDecisions(turns = []) {
    const byId = new Map();
    let sectionMode = "";
    for (const turn of Array.isArray(turns) ? turns : []) {
      const turnNum = Number(turn?.turnNumber) || 1;
      const rawText = String(turn?.responseText ?? turn?.cleanText ?? turn?.markdown ?? turn?.text ?? "");
      if (!rawText) continue;
      let inFence = false;
      for (const rawLine of rawText.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (/^`{3,}/.test(trimmed)) {
          inFence = !inFence;
          continue;
        }
        if (inFence || !trimmed) continue;
        if (/^#{1,4}\s+.*\bopen\b.*\b(?:question|decision)/i.test(trimmed)) {
          sectionMode = "open";
          continue;
        }
        if (/^#{1,4}\s+.*\b(?:locked|resolved)\b.*\b(?:decision|adr|choice)/i.test(trimmed)) {
          sectionMode = "locked";
          continue;
        }
        if (/^#{1,4}\s+/.test(trimmed)) sectionMode = "";
        const m = trimmed.match(DESIGN_LINE_DECISION_RE);
        if (!m) continue;
        const id = String(m[1] || m[2] || m[3] || "").toUpperCase();
        const summary = String(m[4] || "").replace(/\*\*+/g, "").trim().slice(0, 160);
        if (!id || !summary) continue;
        const isDItem = id.startsWith("D");
        const explicitOpen = /\bOPEN\b|\bUNRESOLVED\b/i.test(trimmed);
        const explicitLocked = isDItem || DESIGN_LOCK_MARKER_RE.test(trimmed) || (sectionMode === "locked" && !explicitOpen);
        const prev = byId.get(id);
        const status = explicitLocked ? "locked" : prev?.status === "locked" && !explicitOpen ? "locked" : "open";
        byId.set(id, { id, status, summary, turnNumber: turnNum });
      }
    }
    const open = [], locked = [];
    for (const item of byId.values()) {
      (item.status === "locked" ? locked : open).push(item);
    }
    return { open, locked, allLocked: locked.length > 0 && open.length === 0 };
  }

  /** Builds a clean-room kind==='impl' Stage-0 seed manifest from a locked design sprint. */
  static buildImplHandoffSeed(specOrState = {}, decisions = { open: [], locked: [] }) {
    const src =
      specOrState?.plan ||
      specOrState?.seedManifest ||
      specOrState?.manifest ||
      specOrState?.seed ||
      specOrState ||
      {};
    const baseId = String(src.sprint_id || "DESIGN")
      .trim()
      .replace(/-?(?:DESIGN|DES)$/i, "")
      .slice(0, 11)
      .replace(/[._-]+$/g, "") || "IMPL";
    const sprintId = `${baseId}-IMPL`.slice(0, 16);
    const baseTitle = String(src.title || src.name || baseId)
      .replace(/\s*\(Design\)\s*/i, " ")
      .trim();
    const lockedLines = (decisions?.locked || []).map((d) => `- ${d.id}: ${d.summary}`);
    const objective =
      `Implement locked design decisions from ${src.sprint_id || baseId}:\n` +
      (lockedLines.length > 0 ? lockedLines.join("\n") : "- Execute locked ADR specification.");
    return {
      sprint_id: sprintId,
      name: `${baseTitle} Implementation`,
      title: `${baseTitle} Implementation`,
      kind: "impl",
      gear: "HIGH",
      autonomy_mode: "yolo",
      max_discovery_turns: 1,
      target_projects: Array.isArray(src.target_projects) && src.target_projects.length > 0
        ? src.target_projects.slice()
        : ["tasks"],
      context_files: Array.isArray(src.context_files) ? src.context_files.slice() : [],
      manual_actions: [],
      objective,
      prompt: objective,
    };
  }

  /** Renders the Open vs. Locked Design Decisions section and 1-click impl handoff button. */
  static renderDesignDecisionsSection(doc, specOrState = null, turns = [], onSpawnImpl = null) {
    if (!doc || typeof doc.createElement !== "function") return null;
    if (SprintArchetypeHelper.resolveKind(specOrState, "impl") !== "design") return null;
    const decisions = SprintArchetypeHelper.extractDesignDecisions(turns);
    const box = doc.createElement("div");
    box.className = "gx-design-decisions-panel";
    box.style.cssText =
      "margin:8px 0;padding:8px 10px;border-radius:8px;border:1px solid rgba(244,114,182,0.35);background:rgba(236,72,153,0.07);";

    const hdr = doc.createElement("div");
    hdr.className = "gx-design-decisions-hdr";
    hdr.textContent =
      `Design Decisions — ${decisions.open.length} Open · ${decisions.locked.length} Locked` +
      (decisions.allLocked ? " (Ready for impl handoff)" : "");
    hdr.style.cssText = "font-size:11px;font-weight:700;color:#fbcfe8;margin-bottom:6px;";
    box.appendChild(hdr);

    const appendGroup = (label, items, toneColor, prefix) => {
      const grp = doc.createElement("div");
      grp.style.cssText = "margin-bottom:6px;font-size:11px;";
      const titleEl = doc.createElement("div");
      titleEl.textContent = `${label} (${items.length})`;
      titleEl.style.cssText = `font-weight:600;color:${toneColor};margin-bottom:2px;`;
      grp.appendChild(titleEl);
      if (items.length === 0) {
        const emptyEl = doc.createElement("div");
        emptyEl.textContent = "None";
        emptyEl.style.cssText = "opacity:0.65;padding-left:8px;";
        grp.appendChild(emptyEl);
      } else {
        for (const it of items) {
          const row = doc.createElement("div");
          row.className = `gx-design-decision-${it.status}`;
          row.textContent = `${prefix} ${it.id}: ${it.summary}`;
          row.style.cssText = "padding:1px 0 1px 8px;line-height:1.35;";
          grp.appendChild(row);
        }
      }
      box.appendChild(grp);
    };
    appendGroup("Open Questions", decisions.open, "#fde68a", "❓");
    appendGroup("Locked Decisions", decisions.locked, "#86efac", "🔒");

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "gx-btn gx-spawn-impl-btn";
    btn.textContent = SprintArchetypeHelper.SPAWN_IMPL_BUTTON_LABEL;
    btn.disabled = !decisions.allLocked;
    btn.title = decisions.allLocked
      ? "Spawn a fresh implementation sprint tab seeded with locked design decisions"
      : "Resolve remaining open P{t}.{k} questions and lock at least one decision first";
    if (decisions.allLocked && typeof onSpawnImpl === "function") {
      const handoffSeed = SprintArchetypeHelper.buildImplHandoffSeed(specOrState, decisions);
      btn.addEventListener("click", () => onSpawnImpl(handoffSeed, decisions));
    }
    box.appendChild(btn);
    return box;
  }

  /** Invokes POST /corpus-hook on localhost:8766 when batch or plan defines post_batch_hook. */
  static async invokePostBatchHook(bridge, payload = {}) {
    const hook = SprintPlanReducer.normalizePostBatchHook(payload.hook || payload.post_batch_hook);
    if (!hook) return { ok: true, skipped: true, hook: null, s_update: null, written_files: [], detail: "" };
    if (!bridge) {
      return { ok: false, skipped: false, hook, s_update: null, written_files: [], detail: "Bridge unavailable for POST /corpus-hook." };
    }
    const body = {
      hook,
      post_batch_hook: hook,
      sprint_id: String(payload.sprint_id || payload.sprintId || ""),
      batch_id: String(payload.batch_id || payload.batchId || ""),
      kind: String(payload.kind || "corpus"),
      expected_files: Array.isArray(payload.expected_files) ? payload.expected_files : [],
      verified_files: Array.isArray(payload.verified_files) ? payload.verified_files : [],
      ...(payload.session_id ? { session_id: payload.session_id } : {}),
      ...(payload.tab_id !== undefined && payload.tab_id !== null ? { tab_id: payload.tab_id } : {}),
      ...(payload.chat_scope ? { chat_scope: payload.chat_scope } : {}),
    };
    let rawRes = null;
    if (typeof bridge.corpusHook === "function") {
      rawRes = await bridge.corpusHook(body);
    } else if (typeof bridge._request === "function") {
      rawRes = await bridge._request("POST", "/corpus-hook", body);
    } else if (typeof bridge.constructor?.performHttpRequest === "function") {
      rawRes = await bridge.constructor.performHttpRequest({
        baseUrl: bridge.baseUrl,
        method: "POST",
        route: "/corpus-hook",
        body,
        fetchFn: bridge.fetchFn,
      });
    } else {
      return { ok: false, skipped: false, hook, s_update: null, written_files: [], detail: "Bridge transport lacks /corpus-hook support." };
    }
    const data = rawRes?.data && typeof rawRes.data === "object" ? rawRes.data : rawRes || {};
    const ok = Boolean(rawRes?.ok !== false && data.ok !== false);
    return {
      ok,
      skipped: false,
      hook,
      s_update: data.s_update || null,
      written_files: Array.isArray(data.written_files) ? data.written_files : [],
      detail: String(data.detail || data.error || rawRes?.error || ""),
      ledger: data.ledger || null,
    };
  }
}
