/** Tab-isolated pre-promotion session backup and Cmd+R sprint rehydration store. */

import { GemxConfig } from "./GemxConfig.js";
import { SprintHandoffRecoveryHelper } from "./SprintHandoffRecoveryHelper.js";
import { SprintRecoveryCleaner } from "./SprintRecoveryCleaner.js";

/** Persists and rehydrates SprintController snapshots across root and chat scopes. */
export class SprintSessionBackupStore {
  /** Normalize a Gemini path into __root_app__ or a clean chat scope key. */
  static resolveBackupScopeKey(rawScope) {
    const clean = String(rawScope || "").trim().split(/[?#]/, 1)[0];
    if (!clean) return "";
    if (clean === "/app" || /^(?:\/u\/\d+)?\/app\/?$/.test(clean)) return "__root_app__";
    return clean;
  }

  /** Return a positive integer tabId from coordinator or HUD collaborators. */
  static resolveTabId(coord) {
    const ctrl = coord?.hud?.sprintController;
    const raw =
      coord?.tabId ??
      ctrl?.tabId ??
      coord?.hud?.tabId ??
      coord?.hud?.injector?.tabId ??
      coord?.hud?.bridge?.tabId ??
      null;
    const num = Number(raw);
    return Number.isInteger(num) && num > 0 && typeof raw !== "boolean" ? num : null;
  }

  /** Resolve sender tabId via runtimeMessenger when not synchronously bound. */
  static async resolveTabIdAsync(coord) {
    const syncId = SprintSessionBackupStore.resolveTabId(coord);
    if (syncId !== null || !coord?.sessionStorageArea) return syncId;
    if (coord._resolvingTabIdPromise) return await coord._resolvingTabIdPromise;
    const messenger = SprintRecoveryCleaner.bindRuntimeMessenger(
      coord.hud?.runtimeMessenger || coord.hud?.sprintController?.runtimeMessenger,
      { doc: coord.doc, win: coord.win }
    );
    if (typeof messenger !== "function") return null;
    coord._resolvingTabIdPromise = Promise.resolve(
      messenger({ type: GemxConfig.MSG.GET_SENDER_TAB_CONTEXT })
    )
      .then((res) => {
        const parsed = Number(res?.tabId);
        if (Number.isInteger(parsed) && parsed > 0) {
          coord.tabId = parsed;
          if (coord.hud?.sprintController && !coord.hud.sprintController.tabId) {
            coord.hud.sprintController.tabId = parsed;
          }
          return parsed;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        coord._resolvingTabIdPromise = null;
      });
    return await coord._resolvingTabIdPromise;
  }

  /** Apply restored sprint state onto SprintController and refresh HUD views. */
  static applyRehydratedSprintState(coord, ctrl, restored) {
    ctrl.state = restored;
    ctrl._persistState?.();
    ctrl._emitStateChange?.();
    coord?.hud?._syncSprintHud?.();
    if (coord?.hud?.drawerMode === "sprint") coord.hud?.renderDrawer?.();
  }

  static async _tryRehydrateRootSession(coord, ctrl, rawScope) {
    if (coord._rootRehydratePromise) return await coord._rootRehydratePromise;
    const cleanScope = String(rawScope || "/app").trim().split(/[?#]/, 1)[0] || "/app";
    coord._rootRehydratePromise = (async () => {
      const tabId = await SprintSessionBackupStore.resolveTabIdAsync(coord);
      if (!tabId || !coord.sessionStorageArea || ctrl.hasPlanOrSeed?.()) return false;
      const attemptKey = `__root_app__::${tabId}`;
      if (coord._rehydrateAttemptedScopes.has(attemptKey)) return false;
      coord._rehydrateAttemptedScopes.add(attemptKey);
      const loaded = await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
        tabId,
        scopePath: cleanScope,
        sessionArea: coord.sessionStorageArea,
        consumeOnPromoted: false,
      });
      if (!loaded || ctrl.hasPlanOrSeed?.()) return false;
      SprintSessionBackupStore.applyRehydratedSprintState(coord, ctrl, {
        ...ctrl.state,
        ...loaded,
      });
      return true;
    })().finally(() => {
      coord._rootRehydratePromise = null;
    });
    return await coord._rootRehydratePromise;
  }

  static _safeStorageGet(storage, keys, onItems, onError = null) {
    if (typeof storage?.get !== "function") {
      onError?.();
      return;
    }
    let settled = false;
    const finishErr = () => {
      if (settled) return;
      settled = true;
      onError?.();
    };
    const finishOk = (items) => {
      if (settled) return;
      settled = true;
      if (globalThis.chrome?.runtime?.lastError) {
        onError?.();
        return;
      }
      Promise.resolve(onItems(items)).catch(() => onError?.());
    };
    try {
      const ret = storage.get(keys, finishOk);
      if (ret && typeof ret.then === "function") ret.then(finishOk, finishErr);
    } catch (_) {
      finishErr();
    }
  }

  static _safeStorageSet(storage, obj) {
    if (typeof storage?.set !== "function") return;
    try {
      const ret = storage.set(obj, () => {
        void globalThis.chrome?.runtime?.lastError;
      });
      if (ret && typeof ret.catch === "function") ret.catch(() => {});
    } catch (_) {}
  }

  static _pruneLegacyRootKeysOnce(coord, bKey) {
    if (
      coord._prunedLegacyRootBackups ||
      typeof coord.storage?.get !== "function" ||
      typeof coord.storage?.set !== "function"
    ) {
      return;
    }
    coord._prunedLegacyRootBackups = true;
    SprintSessionBackupStore._safeStorageGet(coord.storage, [bKey], (items) => {
      const rawMap = items?.[bKey];
      if (!rawMap || typeof rawMap !== "object") return;
      const nextMap = { ...rawMap };
      let pruned = false;
      for (const k of Object.keys(nextMap)) {
        if (SprintSessionBackupStore.resolveBackupScopeKey(k) === "__root_app__") {
          delete nextMap[k];
          pruned = true;
        }
      }
      if (pruned) SprintSessionBackupStore._safeStorageSet(coord.storage, { [bKey]: nextMap });
    });
  }

  /** Save sprint state by chatScope or tabId-keyed pre-promotion session. */
  static backupSprintState(coord, state, maxSavedScopes = 16) {
    const ctrl = coord?.hud?.sprintController;
    if (!ctrl || !state || typeof state !== "object") return;
    const cleanScope = String(ctrl.pathScopeGetter?.() || "").trim().split(/[?#]/, 1)[0];
    const scopeKey = SprintSessionBackupStore.resolveBackupScopeKey(cleanScope);
    if (!scopeKey) return;
    const hasWork = Boolean(state.plan || state.seedManifest);
    const isStoppedOrIdle = state.status === "STOPPED" || (state.status === "IDLE" && !hasWork);
    if (scopeKey === "__root_app__") {
      if (isStoppedOrIdle) coord._ephemeralRootBackup = null;
      else if (hasWork) {
        coord._ephemeralRootBackup = {
          savedAt: Date.now(),
          state: JSON.parse(JSON.stringify(state)),
        };
      }
      if (coord.sessionStorageArea) {
        const snap = JSON.parse(JSON.stringify(state));
        void SprintSessionBackupStore.resolveTabIdAsync(coord).then((tabId) =>
          tabId
            ? SprintHandoffRecoveryHelper.savePrePromotionTabState(snap, {
                tabId,
                scopePath: cleanScope || "/app",
                sessionArea: coord.sessionStorageArea,
              })
            : null
        );
      }
      return;
    }
    if (coord.sessionStorageArea && (hasWork || state.status === "STOPPED")) {
      void SprintSessionBackupStore.resolveTabIdAsync(coord).then((tabId) =>
        tabId
          ? SprintHandoffRecoveryHelper.clearPrePromotionTabState({
              tabId,
              sessionArea: coord.sessionStorageArea,
            })
          : null
      );
    }
    if (typeof coord.storage?.get !== "function" || typeof coord.storage?.set !== "function") {
      return;
    }
    const bKey = GemxConfig.STORAGE_KEY_SPRINT_BACKUPS || "wmcGemxSprintBackups_v1";
    SprintSessionBackupStore._safeStorageGet(coord.storage, [bKey], (items) => {
      const map = { ...(items?.[bKey] || {}) };
      for (const k of Object.keys(map)) {
        if (SprintSessionBackupStore.resolveBackupScopeKey(k) === "__root_app__") delete map[k];
      }
      if (isStoppedOrIdle) {
        delete map[scopeKey];
      } else if (hasWork) {
        map[scopeKey] = { savedAt: Date.now(), state: JSON.parse(JSON.stringify(state)) };
        const rootSt = coord._ephemeralRootBackup?.state;
        const rootId = rootSt?.plan?.sprint_id || rootSt?.seedManifest?.sprint_id || "";
        const curId = state.plan?.sprint_id || state.seedManifest?.sprint_id || "";
        if (coord._ephemeralRootBackup && (!rootId || rootId === curId)) {
          coord._ephemeralRootBackup = null;
        }
        const entries = Object.entries(map).sort(
          (a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0)
        );
        for (let i = maxSavedScopes; i < entries.length; i++) delete map[entries[i][0]];
      }
      SprintSessionBackupStore._safeStorageSet(coord.storage, { [bKey]: map });
    });
  }

  /** Rehydrate SprintController after Cmd+R and migrate root session state. */
  static tryRehydrateReloadedSprint(coord) {
    if (!coord) return Promise.resolve(false);
    const ctrl = coord.hud?.sprintController;
    const bKey = GemxConfig.STORAGE_KEY_SPRINT_BACKUPS || "wmcGemxSprintBackups_v1";
    SprintSessionBackupStore._pruneLegacyRootKeysOnce(coord, bKey);
    if (!ctrl || ctrl.hasPlanOrSeed?.()) return Promise.resolve(false);
    const cleanScope = String(ctrl.pathScopeGetter?.() || "").trim().split(/[?#]/, 1)[0];
    const scopeKey = SprintSessionBackupStore.resolveBackupScopeKey(cleanScope);
    if (!scopeKey) return Promise.resolve(false);
    if (scopeKey === "__root_app__") {
      return coord.sessionStorageArea
        ? SprintSessionBackupStore._tryRehydrateRootSession(coord, ctrl, cleanScope || "/app")
        : Promise.resolve(false);
    }
    if (typeof coord.storage?.get !== "function" || coord._rehydrateAttemptedScopes.has(scopeKey)) {
      return Promise.resolve(false);
    }
    coord._rehydrateAttemptedScopes.add(scopeKey);
    return new Promise((resolve) => {
      SprintSessionBackupStore._safeStorageGet(
        coord.storage,
        [bKey],
        async (items) => {
          if (ctrl.hasPlanOrSeed?.()) {
            resolve(false);
            return;
          }
          const map = { ...(items?.[bKey] || {}) };
          let pruned = false;
          let migratedRoot = false;
          for (const k of Object.keys(map)) {
            if (SprintSessionBackupStore.resolveBackupScopeKey(k) === "__root_app__") {
              delete map[k];
              pruned = true;
            }
          }
          let rec = map[scopeKey];
          if ((!rec?.state || (!rec.state.plan && !rec.state.seedManifest)) && coord._ephemeralRootBackup?.state) {
            rec = coord._ephemeralRootBackup;
            coord._ephemeralRootBackup = null;
            migratedRoot = true;
          }
          if ((!rec?.state || (!rec.state.plan && !rec.state.seedManifest)) && coord.sessionStorageArea) {
            const tabId = await SprintSessionBackupStore.resolveTabIdAsync(coord);
            const sessState = tabId
              ? await SprintHandoffRecoveryHelper.loadPrePromotionTabState({
                  tabId,
                  scopePath: cleanScope,
                  sessionArea: coord.sessionStorageArea,
                  consumeOnPromoted: true,
                })
              : null;
            if (sessState) {
              rec = { state: sessState };
              migratedRoot = true;
            }
          }
          if (!rec?.state || (!rec.state.plan && !rec.state.seedManifest)) {
            if (pruned) SprintSessionBackupStore._safeStorageSet(coord.storage, { [bKey]: map });
            resolve(false);
            return;
          }
          const restored = { ...ctrl.state, ...rec.state };
          if (ctrl.constructor?.isBusyStatus?.(restored.status)) {
            restored.status = "PAUSED";
            restored.statusDetail = "Paused after page reload — click Resume to continue sprint.";
          }
          if (migratedRoot || pruned) {
            map[scopeKey] = { savedAt: Date.now(), state: JSON.parse(JSON.stringify(restored)) };
            SprintSessionBackupStore._safeStorageSet(coord.storage, { [bKey]: map });
          }
          SprintSessionBackupStore.applyRehydratedSprintState(coord, ctrl, restored);
          resolve(true);
        },
        () => resolve(false)
      );
    });
  }
}
