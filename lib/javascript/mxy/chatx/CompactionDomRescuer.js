import { GeminiChatHarvester } from "./GeminiChatHarvester.js";
import { GemxConfig } from "./GemxConfig.js";

/** Harvests intact pre-compaction DOM turns and stages a clean-room ATTACH rescue tab. */
export class CompactionDomRescuer {
  /** Formats a deterministic <= 16-char rescue pack filename from chat scope or shorthand. */
  static formatRescuePackName(opts = {}, chatId = "", shorthand = "", fallbackScope = "chat") {
    const raw = String(
      opts?.chatId ||
        chatId ||
        String(shorthand || "").replace(/^@chat:/i, "") ||
        fallbackScope ||
        "chat"
    )
      .trim()
      .toLowerCase();
    const id5 = String(GemxConfig.fnv1aHex(raw || "chat") || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .padStart(5, "0")
      .slice(0, 5);
    return `rescue_${id5}.txt`;
  }

  /** Builds the clean-room compaction rescue handoff prompt for intact DOM turns. */
  static buildRescuePrompt(maxIntactTurn, compactedTurn, activePlan = null, evictedSummary = "") {
    const reason = evictedSummary || "server-side KV context eviction";
    const lines = [
      "[HIGH]",
      "",
      "### CLEAN-ROOM COMPACTION RESCUE HANDOFF",
      `- Source chat compacted on Turn #${compactedTurn} (${reason}).`,
      `- Intact browser DOM Turns 1..${maxIntactTurn} were harvested before Turn #${compactedTurn} and attached in the rescue pack; Turn #${compactedTurn} was quarantined.`,
    ];
    if (activePlan?.sprint_id) {
      lines.push(`- Active Sprint: ${activePlan.sprint_id} (${activePlan.title || "safe-branch continuation"}).`);
    }
    lines.push("- Review the attached workspace governance files and rescued DOM digest, then continue cleanly from the last verified state.");
    return lines.join("\n");
  }

  /** Harvests intact DOM Turns 1..maxIntactTurn via GeminiChatHarvester or markdown fallback. */
  static async harvestIntactDomPrefix(guard, maxIntactTurn, compactedTurn, domTurns, bridge, opts = {}) {
    let rescuedTurns = [];
    let quarantinedTurns = [];
    const activeHarvester =
      opts.harvester ||
      guard?.harvester ||
      guard?.hud?.archiveController?.harvester ||
      (guard?.doc && bridge ? new GeminiChatHarvester({ doc: guard.doc, win: guard.win, bridge }) : null);
    if (activeHarvester && typeof activeHarvester.harvestFullChat === "function" && bridge?.archiveChat) {
      const origArchive = activeHarvester.bridge;
      activeHarvester.bridge = {
        ...origArchive,
        archiveChat: async (payload) => {
          const rawList = Array.isArray(payload.turns) ? payload.turns : [];
          rescuedTurns = rawList.filter((t, i) => (Number(t.turn_index) || i + 1) <= maxIntactTurn);
          quarantinedTurns = rawList
            .filter((t, i) => (Number(t.turn_index) || i + 1) >= compactedTurn)
            .map((t, i) => Number(t.turn_index) || maxIntactTurn + i + 1);
          return await bridge.archiveChat({
            ...payload,
            capture_source: "gemx_compaction_rescue",
            compacted_at_turn: compactedTurn,
            turns: rescuedTurns,
          });
        },
      };
      try {
        const hRes = await activeHarvester.harvestFullChat({
          url: opts.url || guard?.win?.location?.href || guard?._scopePath || "/app",
          sprintId: guard?.hud?.sprintController?.state?.plan?.sprint_id || null,
        });
        if (hRes?.ok && hRes.shorthand) {
          return {
            shorthand: hRes.shorthand,
            chatId: hRes.chatId || null,
            rescuedTurns,
            quarantinedTurns,
            fallbackDigestSpec: null,
          };
        }
      } finally {
        activeHarvester.bridge = origArchive;
      }
    }
    rescuedTurns = domTurns.filter((t, i) => (Number(t.turnNumber) || i + 1) <= maxIntactTurn);
    quarantinedTurns = domTurns
      .filter((t, i) => (Number(t.turnNumber) || i + 1) >= compactedTurn)
      .map((t, i) => Number(t.turnNumber) || maxIntactTurn + i + 1);
    const evicted = guard?._lastSummary?.evictedSummary || "KV eviction";
    const content =
      [
        `# Rescued Un-Compacted DOM Transcript (Turns 1..${maxIntactTurn})`,
        `- Quarantined Compacted Turn: #${compactedTurn} (${evicted})`,
        "",
        ...rescuedTurns.map(
          (t, i) =>
            `## Turn ${t.turnNumber || i + 1}\n### User\n${t.promptText || ""}\n\n### Assistant\n${t.rawVisibleText || t.proseOnlyText || ""}`
        ),
      ].join("\n") + "\n";
    const fallbackDigestSpec = {
      name: "rescued_dom_turns.md",
      uploadName: "rescued_dom_turns.md",
      safeName: "rescued_dom_turns.md",
      bytes: content.length,
      encoding: "utf-8",
      mimeType: "text/markdown",
      content,
      isActualUpload: true,
    };
    return { shorthand: null, chatId: null, rescuedTurns, quarantinedTurns, fallbackDigestSpec };
  }

  /** Orchestrates DOM prefix harvest, governance pack assembly, and new-tab ATTACH staging. */
  static async rescueAndHandoff(guard, opts = {}) {
    const domTurns = opts.turns || guard?.hud?.turns || [];
    const compactedTurn = Math.max(
      1,
      Math.trunc(Number(opts.compactedAtTurn || guard?._lastSummary?.compactedAtTurn || domTurns.length || 1))
    );
    const maxIntactTurn = Math.max(0, compactedTurn - 1);
    const bridge = opts.bridge || guard?.bridge || guard?.hud?.bridge || null;
    const messenger =
      opts.runtimeMessenger ||
      guard?.hud?.runtimeMessenger ||
      guard?.hud?.sprintController?.runtimeMessenger ||
      null;
    const { shorthand, chatId, rescuedTurns, quarantinedTurns, fallbackDigestSpec } =
      await CompactionDomRescuer.harvestIntactDomPrefix(guard, maxIntactTurn, compactedTurn, domTurns, bridge, opts);

    const activePlan = guard?.hud?.sprintController?.state?.plan || null;
    const files = ["AGENTS.md", "Makefile", "config/prompts/profiles/gemini_web.md"];
    for (const cf of activePlan?.context_files || []) if (cf && !files.includes(cf)) files.push(cf);
    if (shorthand) files.push(shorthand);

    const fallbackScope = guard?._scopeSlug ? guard._scopeSlug(opts?.scopePath || guard._scopePath) : "chat";
    const packName = CompactionDomRescuer.formatRescuePackName(opts, chatId, shorthand, fallbackScope);
    let fileSpecs = fallbackDigestSpec ? [fallbackDigestSpec] : [];
    const packRes =
      typeof bridge?.packFiles === "function" ? await bridge.packFiles({ files, mode: "pack", packName }) : null;
    if (packRes?.ok && Array.isArray(packRes.data?.file_specs)) {
      fileSpecs = [...packRes.data.file_specs, ...(shorthand ? [] : fileSpecs)];
    }

    const prompt = CompactionDomRescuer.buildRescuePrompt(
      maxIntactTurn,
      compactedTurn,
      activePlan,
      guard?._lastSummary?.evictedSummary || ""
    );
    const relayRes =
      typeof messenger === "function"
        ? await messenger({
            type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
            target: "new",
            gear: "HIGH",
            shouldSend: Boolean(opts.shouldSend),
            fileSpecs,
            prompt,
          })
        : { ok: true, staged: true };
    guard?.hud?.showNotice?.(
      `🛟 Rescued intact DOM Turns 1..${maxIntactTurn} (quarantined Turn #${compactedTurn}) into fresh tab.`,
      false
    );
    return {
      ok: Boolean(relayRes?.ok !== false),
      shorthand,
      packName,
      compactedAtTurn: compactedTurn,
      rescuedTurnCount: rescuedTurns.length,
      quarantinedTurns,
      fileSpecs,
      prompt,
    };
  }
}
