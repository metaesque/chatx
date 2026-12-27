/** Non-destructive toast-guided live Gemini UI self-test runner for HUD Actions -> Test UI. */

import { GemxConfig } from "./GemxConfig.js";

const PROBE_FILE_NAME = "gemx_ui_selftest.txt";
const PROBE_MARKER = "[GEMX-UI-SELFTEST-NON-DESTRUCTIVE]";
const GEAR_RE = /\b(extra\s+high|xhigh|high|medium|med|low)\b/i;
const THINK_SHOW_RE = /\bshow\s+thinking\b/i;
const THINK_HIDE_RE = /\bhide\s+thinking\b/i;
const EDITOR_SEL = '.ql-editor, rich-textarea [contenteditable="true"], [role="textbox"][contenteditable="true"]';
const SIDEBAR_SEL = "bard-sidenav, side-navigation-v2, mat-sidenav, nav, aside";
const TURN_SEL = "user-query, model-response, message-content";

/** Runs 4 non-destructive live Gemini UI checks and captures /ui-snapshot on failure. */
export class LiveUiSelfTestRunner {
  static PROBE_FILE_NAME = PROBE_FILE_NAME;
  static PROBE_MARKER = PROBE_MARKER;
  static _inFlight = false;

  /** Initializes runner dependencies from an options object or GemxHudView instance. */
  constructor(opts = {}) {
    this.hud = opts.hud || null;
    this.doc = opts.doc || this.hud?.doc || globalThis.document || null;
    this.win = opts.win || this.hud?.win || globalThis.window || null;
    this.runtimeMessenger =
      typeof opts.runtimeMessenger === "function"
        ? opts.runtimeMessenger
        : typeof this.hud?.runtimeMessenger === "function"
        ? this.hud.runtimeMessenger.bind(this.hud)
        : null;
    this.notifyFn =
      typeof opts.onNotify === "function"
        ? opts.onNotify
        : (msg, isErr = false) => this.hud?.showNotice?.(msg, isErr);
    this.snapshotFn =
      typeof opts.onSnapshot === "function"
        ? opts.onSnapshot
        : (reason) => this.hud?.triggerUiSnapshot?.(reason);
    this.sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
    this.stepDelayMs = Number.isFinite(Number(opts.stepDelayMs)) ? Math.max(0, Number(opts.stepDelayMs)) : 120;
  }

  /** Launches a single-flight self-test run directly from a GemxHudView instance. */
  static async runFromHud(hud, opts = {}) {
    if (LiveUiSelfTestRunner._inFlight && !opts.allowConcurrent) {
      hud?.showNotice?.("Test UI self-test is already running.", false);
      return { ok: false, busy: true, checks: [], snapshot: null };
    }
    LiveUiSelfTestRunner._inFlight = true;
    try {
      const runner = new LiveUiSelfTestRunner({ hud, ...opts });
      return await runner.runAll(opts);
    } finally {
      LiveUiSelfTestRunner._inFlight = false;
    }
  }

  /** Runs all 4 non-destructive checks sequentially and saves /ui-snapshot on failure. */
  async runAll(opts = {}) {
    const plan = [
      { id: "picker_roundtrip", label: "Model/level round-trip", fn: () => this.checkModelLevelRoundTrip(opts) },
      { id: "show_thinking", label: "Show thinking reveal", fn: () => this.checkShowThinkingReveal(opts) },
      { id: "draft_chip_stage", label: "Draft + chip stage/restore", fn: () => this.checkDraftAndChipStageRestore(opts) },
      { id: "turn_sidebar_identity", label: "Turn/sidebar/identity", fn: () => this.checkTurnSidebarIdentity(opts) },
    ];
    const checks = [];
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      this.notifyFn(`Test UI [${i + 1}/${plan.length}]: ${step.label}...`, false);
      let out;
      try {
        out = await step.fn();
      } catch (err) {
        out = { ok: false, detail: err && err.message ? err.message : String(err) };
      }
      checks.push({ id: step.id, label: step.label, ok: Boolean(out?.ok), skipped: Boolean(out?.skipped), detail: String(out?.detail || "") });
    }
    const failed = checks.filter((c) => !c.ok);
    const passedCount = checks.length - failed.length;
    let snapshot = null;
    if (failed.length > 0) {
      const reason = `live_ui_selftest_failure:${failed.map((c) => c.id).join(",")}`;
      try {
        snapshot = await Promise.resolve(this.snapshotFn({ reason, failedChecks: failed }));
      } catch (err) {
        snapshot = { ok: false, error: err && err.message ? err.message : String(err) };
      }
      const failNames = failed.map((c) => `${c.id} (${c.detail || "failed"})`).join("; ");
      const snapNote = snapshot?.relPath ? ` Snapshot: ${snapshot.relPath}` : "";
      this.notifyFn(`Test UI FAILED (${passedCount}/${checks.length}): ${failNames}.${snapNote}`, true);
      return { ok: false, passedCount, total: checks.length, checks, snapshot };
    }
    this.notifyFn(`Test UI PASSED (${passedCount}/${checks.length}): picker, thinking, draft+chip, and identity verified.`, false);
    return { ok: true, passedCount, total: checks.length, checks, snapshot: null };
  }

  /** Check 1: Switches thinking level to an alternate gear and restores the original gear. */
  async checkModelLevelRoundTrip(opts = {}) {
    const inspected = await this._inspectCurrentMode();
    if (!inspected.ok) return { ok: false, detail: inspected.detail || "Mode picker inspection unavailable" };
    const origGear = this._extractGear(inspected.summary) || "MED";
    const altGear = opts.alternateGear || (origGear === "HIGH" ? "MED" : "HIGH");
    let switchRes = null;
    let restoreRes = null;
    try {
      switchRes = await this._ensureThinkingGear(altGear);
      if (!switchRes?.verified) {
        return { ok: false, detail: `Switch to ${altGear} failed: ${switchRes?.logMsg || switchRes?.statusCode || "unverified"}` };
      }
      await this.sleepFn(this.stepDelayMs);
    } finally {
      restoreRes = await this._ensureThinkingGear(origGear).catch((err) => ({ verified: false, logMsg: err?.message || String(err) }));
    }
    if (!restoreRes?.verified) {
      return { ok: false, detail: `Restore to ${origGear} failed: ${restoreRes?.logMsg || restoreRes?.statusCode || "unverified"}` };
    }
    return { ok: true, detail: `Round-trip ${origGear} -> ${altGear} -> ${origGear} (${inspected.summary || "verified"})` };
  }

  /** Check 2: Verifies Show thinking toggle reveals thoughts and restores collapsed state. */
  async checkShowThinkingReveal(opts = {}) {
    const d = this.doc;
    if (!d || typeof d.querySelectorAll !== "function") {
      return { ok: false, detail: "Document unavailable for Show thinking check" };
    }
    const buttons = this._queryAll(d, 'button, [role="button"]').filter((el) => !this._isInjected(el));
    const showBtn = buttons.find((el) => THINK_SHOW_RE.test(this._elText(el)));
    const hideBtn = buttons.find((el) => THINK_HIDE_RE.test(this._elText(el)));
    if (!showBtn && hideBtn) {
      return { ok: true, detail: "Thinking block already expanded (Hide thinking visible)" };
    }
    if (!showBtn) {
      const hasTurns = this._queryAll(d, TURN_SEL).some((el) => !this._isInjected(el));
      if (opts.requireThinkingToggle) return { ok: false, detail: "Show thinking button not found in DOM" };
      return { ok: true, skipped: true, detail: hasTurns ? "No collapsed Show thinking toggle on current turns" : "No chat turns yet; skipped" };
    }
    let revealed = false;
    try {
      showBtn.click?.();
      await this.sleepFn(this.stepDelayMs);
      const afterBtns = this._queryAll(d, 'button, [role="button"]').filter((el) => !this._isInjected(el));
      const nowHide = afterBtns.find((el) => THINK_HIDE_RE.test(this._elText(el)));
      const expandedAttr = String(showBtn.getAttribute?.("aria-expanded") || "").toLowerCase() === "true";
      const thoughtPanel = this._queryAll(d, "model-thoughts, .thoughts-content, .thoughts-container").some((el) => !this._isInjected(el));
      revealed = Boolean(nowHide || expandedAttr || thoughtPanel);
      if (nowHide) {
        nowHide.click?.();
        await this.sleepFn(this.stepDelayMs);
      } else if (expandedAttr) {
        showBtn.click?.();
        await this.sleepFn(this.stepDelayMs);
      }
    } catch (err) {
      return { ok: false, detail: `Show thinking click error: ${err?.message || err}` };
    }
    return revealed ? { ok: true, detail: "Show thinking revealed and restored" } : { ok: false, detail: "Clicking Show thinking did not reveal thoughts" };
  }

  /** Check 3: Stages a synthetic draft snippet + file chip with shouldSend=false and restores draft. */
  async checkDraftAndChipStageRestore() {
    const editor = this._findEditor();
    const origDraft = this._readEditorText(editor);
    const probeSpec = { name: PROBE_FILE_NAME, safeName: PROBE_FILE_NAME, mimeType: "text/plain", content: "gemx non-destructive self-test\n" };
    let stagedOk = false;
    let stageErr = "";
    try {
      if (this.runtimeMessenger) {
        const res = await this.runtimeMessenger({
          type: GemxConfig.MSG.STAGE_FILES_IN_TAB,
          fileSpecs: [probeSpec],
          promptSnippet: PROBE_MARKER,
          shouldSend: false,
          replaceDraft: false,
        });
        stagedOk = Boolean(res?.ok && res?.sent !== true);
        if (!stagedOk) stageErr = String(res?.error || (res?.sent ? "Unexpected send during self-test" : "STAGE_FILES_IN_TAB failed"));
      } else if (editor) {
        this._writeEditorText(editor, origDraft ? `${origDraft}\n${PROBE_MARKER}` : PROBE_MARKER);
        stagedOk = this._readEditorText(editor).includes(PROBE_MARKER);
        if (!stagedOk) stageErr = "Composer did not accept test snippet";
      } else {
        stageErr = "Composer editor and runtime relay unavailable";
      }
      await this.sleepFn(this.stepDelayMs);
    } finally {
      this._removeProbeChip();
      await this._restoreDraft(editor, origDraft);
    }
    if (!stagedOk) return { ok: false, detail: stageErr || "Non-destructive stage failed" };
    const afterDraft = editor ? this._readEditorText(editor) : origDraft;
    if (afterDraft !== origDraft) {
      return { ok: false, detail: "Composer draft did not restore cleanly after self-test" };
    }
    return { ok: true, detail: "Staged probe draft + chip (no send) and restored original draft" };
  }

  /** Check 4: Verifies turn DOM inspector, sidebar container, and account identity extraction. */
  async checkTurnSidebarIdentity() {
    const d = this.doc;
    const domTurns = d ? this._queryAll(d, TURN_SEL).filter((el) => !this._isInjected(el)).length : 0;
    const hudTurns = Array.isArray(this.hud?.turns) ? this.hud.turns.length : domTurns;
    const sidebarFound = Boolean(d && this._queryAll(d, SIDEBAR_SEL).some((el) => !this._isInjected(el)));
    let idRes = null;
    if (this.runtimeMessenger) {
      idRes = await this.runtimeMessenger({ type: GemxConfig.MSG.EXTRACT_ACCOUNT_IDENTITY });
    } else if (typeof this.win?.__WMC_GEMINI_RUNTIME__?.extractVerifiedAccountIdentity === "function") {
      const identity = this.win.__WMC_GEMINI_RUNTIME__.extractVerifiedAccountIdentity(d);
      idRes = { ok: Boolean(identity), identity };
    }
    const idObj = idRes?.identity || idRes || null;
    const hasIdentity = Boolean(idRes?.ok !== false && idObj && (idObj.email || idObj.gaiaId || idObj.verified || Number.isInteger(idObj.userIndex)));
    if (idObj?.conflict) return { ok: false, detail: "Account identity conflict detected across sources" };
    if (!sidebarFound) return { ok: false, detail: "Gemini sidebar/navigation container not found" };
    if (!hasIdentity) return { ok: false, detail: `Account identity unavailable (${idRes?.error || "no identity fields"})` };
    const who = idObj.email || `slot /u/${idObj.userIndex ?? 0}`;
    return { ok: true, detail: `turns=${hudTurns}, sidebar=ok, identity=${who}` };
  }

  async _inspectCurrentMode() {
    if (this.runtimeMessenger) {
      const res = await this.runtimeMessenger({ type: GemxConfig.MSG.INSPECT_MODE_IN_TAB });
      if (res?.ok && res?.summary) return { ok: true, summary: String(res.summary) };
      if (res?.error) return { ok: false, detail: String(res.error) };
    }
    const mw = this.win?.__WMC_GEMINI_RUNTIME__ || null;
    if (typeof mw?.getClosedModeSummary === "function") {
      const sum = String(mw.getClosedModeSummary(mw.findModeSwitcherButton?.("")) || "").trim();
      if (sum && sum !== "none detected") return { ok: true, summary: sum };
    }
    return { ok: false, detail: "Could not read active mode summary" };
  }

  async _ensureThinkingGear(targetLevel) {
    if (this.runtimeMessenger) {
      return await this.runtimeMessenger({ type: GemxConfig.MSG.ENSURE_THINKING_IN_TAB, targetLevel });
    }
    const mw = this.win?.__WMC_GEMINI_RUNTIME__ || null;
    if (typeof mw?.ensureThinkingLevelOnly === "function") {
      return await mw.ensureThinkingLevelOnly(targetLevel, { stepDelayMs: this.stepDelayMs });
    }
    return { verified: false, statusCode: GemxConfig.PICKER_STATUS.UNVERIFIED_PICKER_UI, logMsg: "Picker runtime unavailable" };
  }

  async _restoreDraft(editor, origDraft) {
    if (this.runtimeMessenger) {
      await this.runtimeMessenger({
        type: GemxConfig.MSG.INJECT_PROMPT_IN_TAB,
        prompt: origDraft,
        replaceDraft: true,
        shouldSend: false,
      }).catch(() => {});
    }
    if (editor) this._writeEditorText(editor, origDraft);
  }

  _removeProbeChip() {
    if (!this.doc) return;
    for (const chip of this._queryAll(this.doc, 'uploader-file-preview, [data-test-id*="file-preview" i], [data-test-id*="attachment" i]')) {
      if (this._isInjected(chip) || !this._elText(chip).toLowerCase().includes("gemx_ui_selftest")) continue;
      const rmBtn = this._queryAll(chip, 'button, [role="button"]').find((b) => /remove|delete|close|cancel/i.test(this._elText(b)));
      if (rmBtn) rmBtn.click?.();
      else chip.remove?.();
    }
  }

  _findEditor() {
    return this.doc?.querySelector?.(EDITOR_SEL) || null;
  }

  _readEditorText(editor) {
    if (!editor) return "";
    return String(editor.innerText ?? editor.textContent ?? "");
  }

  _writeEditorText(editor, text) {
    if (!editor) return;
    if ("innerText" in editor) editor.innerText = String(text ?? "");
    else editor.textContent = String(text ?? "");
  }

  _extractGear(summary = "") {
    const m = String(summary || "").match(GEAR_RE);
    if (!m) return "";
    const tok = m[1].toUpperCase();
    if (tok === "MEDIUM" || tok === "MED") return "MED";
    if (tok === "EXTRA HIGH" || tok === "XHIGH") return "XHIGH";
    return tok;
  }

  _isInjected(el) {
    return Boolean(el && (el.id === "wmc-gemx-root" || el.getAttribute?.("data-gemx-injected") != null || el.closest?.("#wmc-gemx-root, [data-gemx-injected]")));
  }

  _elText(el) {
    return [el?.getAttribute?.("aria-label"), el?.textContent, el?.innerText].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  _queryAll(root, sel) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    try { return Array.from(root.querySelectorAll(sel)); } catch (_) { return []; }
  }
}
