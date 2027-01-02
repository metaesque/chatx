/**
 * Maps claimed /composer-queue items into EXECUTE_ATTACH_WORKFLOW requests.
 */

import { GemxConfig } from "./GemxConfig.js";

/** Resolves window geometry, model, and tier routing for new-chat relay items. */
export class RelayAttachMapper {
  /** Returns true when a claimed queue item spawns a new tab or right-docked window. */
  static isNewChatTarget(item = {}) {
    const rawTarget = String(item?.target || "").trim().toLowerCase();
    if (rawTarget === "new" || rawTarget === "window") return true;
    if (!rawTarget && String(item?.window_dock || "").trim().toLowerCase() === "right") {
      return true;
    }
    return false;
  }

  /** Computes target, spawnMode, and optional windowBounds for new-chat launches. */
  static resolveWindowSpawn(item = {}) {
    const rawTarget = String(item?.target || "").trim().toLowerCase();
    const rawMode = String(item?.spawn_mode || item?.spawnMode || "").trim().toLowerCase();
    const rawDock = String(item?.window_dock || item?.windowDock || "").trim().toLowerCase();
    const hintNewWin = item?.window_hints?.new_window ?? item?.windowHints?.newWindow;
    const explicitSame =
      rawMode === "same_window_tab" ||
      rawDock === "same_window" ||
      rawDock === "tab" ||
      hintNewWin === false;
    const wantRightWindow =
      !explicitSame &&
      (rawTarget === "window" ||
        rawMode === "right_docked_window" ||
        rawDock === "right" ||
        hintNewWin === true);
    const spawnMode = wantRightWindow
      ? "right_docked_window"
      : explicitSame
      ? "same_window_tab"
      : undefined;
    const rawBounds = item?.window_bounds || item?.windowBounds || null;
    const windowBounds =
      rawBounds && typeof rawBounds === "object" && !Array.isArray(rawBounds)
        ? { ...rawBounds }
        : null;
    return {
      wantRightWindow,
      explicitSame,
      target: wantRightWindow ? "window" : "new",
      spawnMode,
      windowBounds,
    };
  }

  /** Builds an EXECUTE_ATTACH_WORKFLOW payload forwarding window, model, and tier fields. */
  static buildAttachRequest(item = {}, prepared = {}, opts = {}) {
    const wantFocus = Boolean(opts.wantFocus ?? item?.focus_browser);
    const winOpts = RelayAttachMapper.resolveWindowSpawn(item);
    const seedDiscoveryState = item?.seed_discovery_state || item?.seedDiscoveryState || null;
    const startSprintDiscovery = Boolean(
      item?.start_sprint_discovery || item?.startSprintDiscovery || seedDiscoveryState
    );
    const seedManifest = seedDiscoveryState?.seedManifest || null;
    const tier = String(
      item?.tier || seedDiscoveryState?.tier || seedManifest?.tier || ""
    ).trim();
    const model = String(
      item?.model || seedDiscoveryState?.model || seedManifest?.model || ""
    ).trim();
    const modelSlug = String(item?.model_slug || item?.modelSlug || "").trim();
    const hasAllowFlag =
      item?.allow_family_switch !== undefined || item?.allowFamilySwitch !== undefined;
    const allowFamilySwitch = hasAllowFlag
      ? Boolean(item?.allow_family_switch ?? item?.allowFamilySwitch)
      : Boolean(model);
    const rawWarmup =
      item?.warmup_turn1 ?? item?.warmupTurn1 ?? opts?.warmupTurn1 ?? opts?.warmup_turn1;
    const hasWarmupFlag = typeof rawWarmup === "boolean";
    return {
      type: GemxConfig.MSG.EXECUTE_ATTACH_WORKFLOW,
      target: winOpts.target,
      ...(winOpts.spawnMode ? { spawnMode: winOpts.spawnMode } : {}),
      ...(winOpts.windowBounds ? { windowBounds: winOpts.windowBounds } : {}),
      gear: prepared.gear,
      ...(tier ? { tier } : {}),
      ...(model ? { model } : {}),
      ...(modelSlug ? { modelSlug } : {}),
      ...(allowFamilySwitch ? { allowFamilySwitch: true } : {}),
      ...(hasWarmupFlag ? { warmupTurn1: rawWarmup } : {}),
      shouldSend: Boolean(prepared.shouldSend),
      fileSpecs: prepared.fileSpecs,
      packName: prepared.packName,
      prompt: prepared.prompt,
      activateTab: wantFocus,
      ...(startSprintDiscovery ? { startSprintDiscovery: true } : {}),
      ...(seedDiscoveryState ? { seedDiscoveryState } : {}),
      ...(prepared.sprintId ? { sprintId: prepared.sprintId } : {}),
    };
  }
}
