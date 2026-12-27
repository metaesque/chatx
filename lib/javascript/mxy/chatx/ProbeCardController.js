/**
 * State and execution controller for Mode B [PROBE] scientific-debugging blocks (gemx v1.8.0):
 * - Joins physical trailing-backslash continuation lines on non-comment entries matching
 *   ProbeRunner.join_probe_block_lines and enforces GemxConfig.PROBE.MAX_STEPS (16).
 * - Auto-evaluates allowlisted read-only [PROBE] blocks on the latest completed turn inside
 *   macos-seatbelt-ro (up to MAX_AUTO_PROBE_ROUNDS = 3) and either stages the formatted
 *   output unsent in Gemini's composer (autoSend: false, default) or auto-sends during
 *   active [SPRINT] runs (autoSend: true -> status = "SENT_AUTO").
 * - Pauses non-allowlisted cmd: steps and ask: UI observation steps for inline editing
 *   and 1-click execution (status = "STAGED_MANUAL" or "SENT_MANUAL" when autoSend: true).
 */

import { GemxConfig } from "./GemxConfig.js";
import { InteractivePickerFailOpenPolicy } from "./InteractivePickerFailOpenPolicy.js";
import { PromptAttachmentInjector } from "./PromptAttachmentInjector.js";
import { SelectionGuard } from "./SelectionGuard.js";
import { SprintBatchHydrator } from "./SprintBatchHydrator.js";
import { SprintDiscoveryCoalescer } from "./SprintDiscoveryCoalescer.js";
import { PromptCatalog } from "../core/prompts/PromptCatalog.js";

const FIVE_TICKS = "\x60".repeat(5);
const END = String.fromCharCode(36);
const LBR = String.fromCharCode(91);
const RBR = String.fromCharCode(93);

const PROBE_OPEN_LINE_RE = new RegExp(
  "^\\s*\\" + LBR + "PROBE\\" + RBR + "\\s*" + END,
  "i"
);
const PROBE_CLOSE_LINE_RE = new RegExp(
  "^\\s*\\" + LBR + "/PROBE\\" + RBR + "\\s*" + END,
  "i"
);
const ASK_PREFIX_RE = /^(?:ask|human|ui|manual):/i;
const CMD_PREFIX_RE = /^cmd:/i;
const DOLLAR_CMD_PREFIX = String.fromCharCode(36) + " ";

const CATASTROPHIC_CMD_RE =
  /(?:^|\s)(?:sudo|su)\b|\brm\s+(?:-[A-Za-z]*[rf][A-Za-z]*|--recursive|--force)\b|\b(?:mkfs|diskutil\s+erase|dd\s+if=|srm)\b/;

/** Parses, tracks, and executes Mode B [PROBE] cards across standalone and SPRINT turns. */
export class ProbeCardController {
  static STORAGE_KEY = "wmcGemxExecutedProbes_v1";
  static MAX_STORED_IDS = 64;
  static MAX_STEPS = (GemxConfig.PROBE && GemxConfig.PROBE.MAX_STEPS) || 16;

  /** Initializes bridge/injector bindings, IDLE 5-round default, session history, and card map. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.injector = opts.injector || null;
    this.readController = opts.readController || null;
    this.compactionGuard = opts.compactionGuard || null;
    this.sprintController = opts.sprintController || null;
    this.isYoloTabOwned = typeof opts.isYoloTabOwned === "function" ? opts.isYoloTabOwned : null;
    this.runtimeMessenger = opts.runtimeMessenger || this.injector?.runtimeMessenger || null;
    this.onProbeCompleted = typeof opts.onProbeCompleted === "function" ? opts.onProbeCompleted : null;
    this._explicitMaxRounds = Number.isFinite(Number(opts.maxRounds)) && Number(opts.maxRounds) >= 1 ? Number(opts.maxRounds) : null;
    this.maxRounds = this._explicitMaxRounds || 5;
    this.sessionStore = opts.sessionStore !== undefined ? opts.sessionStore : globalThis.sessionStorage;
    this.pathScope = String(opts.pathScope || globalThis.location?.pathname || "/app");
    this.executedBlockIds = new Set(); this.cardStates = new Map();
    this.setDraftAutoSend = (blockId, autoSend) => this._setDraftAutoSend(blockId, autoSend);
    this._loadExecutedIds();
  }

  _resolveRuntimeMessenger() {
    return this.runtimeMessenger || this.injector?.runtimeMessenger || null;
  }

  _notifyProbeCompleted(opts, eventPayload) {
    const perCallCb = typeof opts?.onProbeCompleted === "function" ? opts.onProbeCompleted : null;
    if (perCallCb) perCallCb(eventPayload);
    if (this.onProbeCompleted && this.onProbeCompleted !== perCallCb) this.onProbeCompleted(eventPayload);
  }

  async _dispatchAutoSendReply(formattedReply, gearTag = "[HIGH]", opts = {}, fileSpecs = []) {
    const safeSpecs = Array.isArray(fileSpecs) ? fileSpecs : [];
    const rawGear = GemxConfig.parsePromptGearTag(gearTag || formattedReply), gear = rawGear === "NONE" ? "HIGH" : rawGear;
    const sendCtx = { gear, prompt: formattedReply, isSprintTurn: Boolean(opts?.isSprintTurn || this.sprintController?.isRunning?.()) };
    const mapOk = (rawRes) => {
      const fo = InteractivePickerFailOpenPolicy.normalizeRelayOrInjectorOutcome(rawRes, sendCtx);
      return { ok: true, sent: true, ...(fo.failOpen ? { failOpenUnverified: true, pickerWarning: fo.warning } : {}), relayResult: rawRes || null };
    };
    if (opts && typeof opts.onAutoSendReply === "function") {
      const cbRes = await opts.onAutoSendReply(formattedReply, gearTag, safeSpecs);
      if (cbRes === undefined || cbRes === null || cbRes === true || (typeof cbRes === "object" && cbRes.ok !== false && cbRes.sent !== false)) return mapOk(cbRes);
      return { ok: false, sent: false, statusCode: cbRes?.statusCode || null, quotaDowngraded: Boolean(cbRes?.quotaDowngraded), activeSummary: cbRes?.activeSummary || "", error: cbRes?.error || "Probe auto-send halted.", relayResult: cbRes };
    }
    const messenger = opts?.runtimeMessenger || this._resolveRuntimeMessenger();
    if (typeof messenger === "function") {
      const relayRes = await messenger({
        type: GemxConfig.MSG.STAGE_AND_SEND_IN_TAB, gear, fileSpecs: safeSpecs, prompt: formattedReply, shouldSend: true,
        ...(sendCtx.isSprintTurn ? { isSprintTurn: true } : {}),
      });
      if (relayRes && relayRes.ok && relayRes.sent !== false) return mapOk(relayRes);
      return { ok: false, sent: false, statusCode: relayRes?.statusCode || null, quotaDowngraded: Boolean(relayRes?.quotaDowngraded), activeSummary: relayRes?.activeSummary || "", error: relayRes?.error || relayRes?.logMsg || "Failed to stage and auto-send [PROBE] reply in tab.", relayResult: relayRes || null };
    }
    const rt = globalThis.window?.__WMC_GEMINI_RUNTIME__;
    if (typeof rt?.injectPromptAndSend === "function") { await rt.injectPromptAndSend(formattedReply); return { ok: true, sent: true, relayResult: { ok: true, sent: true } }; }
    return { ok: false, sent: false, statusCode: null, quotaDowngraded: false, activeSummary: "", error: "Neither onAutoSendReply nor GEMX_STAGE_AND_SEND_IN_TAB relay is available.", relayResult: null };
  }

  _scopedId(blockId) {
    return `${this.pathScope}#${blockId}`;
  }

  _loadExecutedIds() {
    if (!this.sessionStore || typeof this.sessionStore.getItem !== "function") return;
    try {
      const raw = this.sessionStore.getItem(ProbeCardController.STORAGE_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === "string" && item) this.executedBlockIds.add(item);
        }
      }
      const mRoot = this.pathScope.match(/^((?:\/u\/\d+)?\/app)\/[^/]+/);
      if (mRoot) {
        const prefix = mRoot[1] + "#";
        let migrated = false;
        for (const entry of Array.from(this.executedBlockIds)) {
          if (entry.startsWith(prefix)) {
            this.executedBlockIds.add(this.pathScope + "#" + entry.slice(prefix.length));
            this.executedBlockIds.delete(entry);
            migrated = true;
          }
        }
        if (migrated) this._persistExecutedIds();
      }
    } catch (_) {}
  }

  _persistExecutedIds() {
    if (typeof this.sessionStore?.setItem !== "function") return;
    try {
      const all = Array.from(this.executedBlockIds);
      this.executedBlockIds = new Set(all.slice(Math.max(0, all.length - ProbeCardController.MAX_STORED_IDS)));
      this.sessionStore.setItem(ProbeCardController.STORAGE_KEY, JSON.stringify(Array.from(this.executedBlockIds)));
    } catch (_) {}
  }

  /** Migrates /app -> /app/<id> evaluated IDs or reloads sessionStorage when switching chats. */
  syncPathScope(nextScope) {
    const cleanNext = String(nextScope || "").trim() || "/app";
    if (cleanNext === this.pathScope) return false;
    const prevScope = this.pathScope;
    const normPrev = prevScope.replace(/\/+$/, "") || "/app";
    this.pathScope = cleanNext;

    if (/^(?:\/u\/\d+)?\/app$/.test(normPrev) && cleanNext.startsWith(normPrev + "/")) {
      let moved = false;
      for (const entry of Array.from(this.executedBlockIds)) {
        for (const pfx of [prevScope + "#", normPrev + "#"]) {
          if (entry.startsWith(pfx)) {
            this.executedBlockIds.add(cleanNext + "#" + entry.slice(pfx.length));
            this.executedBlockIds.delete(entry);
            moved = true;
            break;
          }
        }
      }
      if (moved) this._persistExecutedIds();
      return true;
    }

    this.cardStates.clear();
    this.executedBlockIds.clear();
    this._loadExecutedIds();
    return true;
  }

  /** Returns true if blockId has already been auto-evaluated in the current chat path scope. */
  hasAutoEvaluated(blockId) {
    return this.executedBlockIds.has(this._scopedId(blockId));
  }

  /** Marks blockId as evaluated and persists the bounded set to sessionStorage. */
  markEvaluated(blockId) {
    if (!blockId) return;
    this.executedBlockIds.add(this._scopedId(blockId));
    this._persistExecutedIds();
  }

  /** Returns true when line ends with an odd (unescaped) count of trailing backslashes. */
  static hasUnescapedTrailingBackslash(line = "") {
    const trimmed = String(line || "").replace(/[ \t]+$/, "");
    if (!trimmed.endsWith("\\")) return false;
    let count = 0;
    let idx = trimmed.length - 1;
    while (idx >= 0 && trimmed[idx] === "\\") {
      count += 1;
      idx -= 1;
    }
    return count % 2 === 1;
  }

  /** Collapses unquoted and double-quoted trailing backslash continuations in rawCmd. */
  static collapseCommandContinuations(rawCmd = "") {
    const norm = String(rawCmd ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!norm.includes("\\") || !norm.includes("\n")) return norm;
    const physLines = norm.split("\n");
    const outParts = [];
    let inSingle = false;
    let inDouble = false;
    let prevUnquotedBs = false;
    for (let idx = 0; idx < physLines.length; idx++) {
      const isLast = idx === physLines.length - 1;
      const seg = prevUnquotedBs ? physLines[idx].replace(/^[ \t]+/, "") : physLines[idx];
      const scan = ProbeCardController._scanLineQuotes(seg, inSingle, inDouble, false);
      inSingle = scan.inSingle;
      inDouble = scan.inDouble;
      if (!isLast && scan.trailingBackslash) {
        if (scan.backslashInDouble) {
          outParts.push(scan.cleanSegment);
          prevUnquotedBs = false;
        } else {
          const stem = scan.cleanSegment.replace(/[ \t]+$/, "");
          if (stem) outParts.push(stem + " ");
          prevUnquotedBs = true;
        }
      } else {
        const piece = prevUnquotedBs ? seg.replace(/[ \t]+$/, "") : seg;
        outParts.push(isLast ? piece : piece + "\n");
        prevUnquotedBs = false;
      }
    }
    return outParts.join("");
  }

  /** Joins quote-aware and trailing-backslash continuations on isolated [PROBE] entries. */
  static joinProbeBlockLines(rawBlockText = "") {
    const lexed = ProbeCardController.lexProbeBlock(rawBlockText);
    return lexed.ok ? lexed.logicalLines.slice() : [];
  }

  /** Extracts deduplicated block and single-line sibling [READ] specs from a capture block. */
  static extractSiblingReadPaths(rawBlockText = "") {
    let lines = String(rawBlockText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    if (lines.length >= 2) {
      const oM = lines[0].trim().match(/^(`{3,6})/);
      const cM = lines[lines.length - 1].trim().match(/^(`{3,6})\s*$/);
      if (oM && cM && cM[1].length >= oM[1].length) lines = lines.slice(1, -1);
    }
    const readOpenRe = new RegExp("^\\s*\\" + LBR + "READ(?:\\s*:[^\\" + RBR + "]*)?\\" + RBR + "\\s*" + END, "i");
    const readCloseRe = new RegExp("^\\s*\\" + LBR + "/READ(?:\\s*:[^\\" + RBR + "]*)?\\" + RBR + "\\s*" + END, "i");
    const hasReadCloseAhead = (fromIdx) => {
      for (let j = fromIdx + 1; j < lines.length; j++) {
        const s = lines[j].trim();
        if (PROBE_OPEN_LINE_RE.test(s)) return false;
        if (readCloseRe.test(s)) return true;
      }
      return false;
    };
    const buf = [];
    let inRead = false;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (inRead && PROBE_OPEN_LINE_RE.test(t)) inRead = false;
      if (!inRead) {
        const mSpace = t.match(GemxConfig.INLINE_READ_SPACE_RE);
        if (mSpace && mSpace[1]) { buf.push(mSpace[1].trim()); continue; }
        const mColon = t.match(GemxConfig.INLINE_READ_COLON_RE);
        if (mColon && mColon[1] && !hasReadCloseAhead(i)) { buf.push(mColon[1].trim()); continue; }
        if (readOpenRe.test(t)) { inRead = true; continue; }
      }
      if (inRead && readCloseRe.test(t)) { inRead = false; continue; }
      if (inRead) buf.push(lines[i]);
    }
    return buf.length > 0 ? GemxConfig.parseReadPaths(buf.join("\n")) : [];
  }

  /** Isolates strictly lines inside [PROBE] ... [/PROBE] and strips sibling [READ] specs. */
  static stripProbeTags(rawBlockText = "") {
    const env = ProbeCardController._extractProbeEnvelopeLines(rawBlockText);
    if (!env.lines) return "";
    return env.lines
      .map((it) => (typeof it === "string" ? it : typeof it?.text === "string" ? it.text : ""))
      .join("\n")
      .trim();
  }

  /** Formats primary button label and dimmed state (Run & Stage vs dimmed Re-run & Stage). */
  static formatPrimaryButtonLabel(cardState = null, autoSend = null) {
    const done = new Set(["STAGED_AUTO", "STAGED_MANUAL", "SENT_AUTO", "SENT_MANUAL"]);
    const effSend = typeof autoSend === "boolean"
      ? autoSend
      : cardState && cardState._draftAutoSendTouched
      ? Boolean(cardState.draftAutoSend)
      : Boolean(cardState && (cardState.draftAutoSend === true || cardState.status === "SENT_AUTO" || cardState.status === "SENT_MANUAL"));
    const isRerun = Boolean(cardState && (done.has(cardState.status) || cardState.alreadyEvaluated === true));
    return {
      label: isRerun ? (effSend ? "Re-run & Send" : "Re-run & Stage") : effSend ? "Run & Send" : "Run & Stage",
      dimmed: isRerun,
    };
  }

  static _extractProbeEnvelopeLines(rawBlockText = "") {
    const unwrapItem = (item, fbLine) => {
      if (typeof item === "string") return { line: fbLine, lineNo: fbLine, text: item };
      if (item && typeof item === "object") {
        const ln = Number(item.line ?? item.lineNo) || fbLine;
        return { line: ln, lineNo: ln, text: typeof item.text === "string" ? item.text : "" };
      }
      return { line: fbLine, lineNo: fbLine, text: "" };
    };
    if (Array.isArray(rawBlockText)) {
      return { ok: true, error: null, lines: rawBlockText.map((it, i) => unwrapItem(it, i + 1)) };
    }
    let phys = String(rawBlockText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    let offset = 0;
    if (phys.length >= 2) {
      const oM = phys[0].trim().match(/^(`{3,6})/);
      const cM = phys[phys.length - 1].trim().match(/^(`{3,6})\s*$/);
      if (oM && cM && cM[1].length >= oM[1].length) {
        phys = phys.slice(1, -1);
        offset = 1;
      }
    }
    const readOpenRe = new RegExp("^\\s*\\" + LBR + "READ(?:\\s*:[^\\" + RBR + "]*)?\\" + RBR + "\\s*" + END, "i");
    const readCloseRe = new RegExp("^\\s*\\" + LBR + "/READ(?:\\s*:[^\\" + RBR + "]*)?\\" + RBR + "\\s*" + END, "i");
    const hasReadCloseAhead = (fromIdx) => {
      for (let j = fromIdx + 1; j < phys.length; j++) {
        const s = phys[j].trim();
        if (PROBE_OPEN_LINE_RE.test(s)) return false;
        if (readCloseRe.test(s)) return true;
      }
      return false;
    };
    const withoutRead = [];
    let inRead = false;
    for (let i = 0; i < phys.length; i++) {
      const trimmed = phys[i].trim();
      const ln = offset + i + 1;
      if (inRead && PROBE_OPEN_LINE_RE.test(trimmed)) inRead = false;
      if (!inRead) {
        if (GemxConfig.INLINE_READ_SPACE_RE.test(trimmed)) continue;
        if (GemxConfig.INLINE_READ_COLON_RE.test(trimmed) && !hasReadCloseAhead(i)) continue;
        if (readOpenRe.test(trimmed)) { inRead = true; continue; }
      }
      if (inRead && readCloseRe.test(trimmed)) { inRead = false; continue; }
      if (!inRead) withoutRead.push({ line: ln, lineNo: ln, text: phys[i] });
    }
    const hasOpen = withoutRead.some((it) => PROBE_OPEN_LINE_RE.test(it.text.trim()));
    if (!hasOpen) {
      return {
        ok: true,
        error: null,
        lines: withoutRead.filter((it) => !PROBE_OPEN_LINE_RE.test(it.text.trim()) && !PROBE_CLOSE_LINE_RE.test(it.text.trim())),
      };
    }
    const kept = [];
    let inProbe = false;
    let openLine = 1;
    for (const it of withoutRead) {
      const t = it.text.trim();
      if (!inProbe && PROBE_OPEN_LINE_RE.test(t)) { inProbe = true; openLine = it.line; continue; }
      if (inProbe && PROBE_CLOSE_LINE_RE.test(t)) { inProbe = false; continue; }
      if (inProbe) kept.push(it);
    }
    if (inProbe) {
      return { ok: false, error: `Unclosed [PROBE] tag opened at line ${openLine} (missing [/PROBE]).`, lines: [] };
    }
    return { ok: true, error: null, lines: kept };
  }

  static _scanLineQuotes(segment, inSingle, inDouble, checkHeredoc = true) {
    let sQ = Boolean(inSingle);
    let dQ = Boolean(inDouble);
    const n = segment.length;
    const rtrimLen = segment.replace(/[ \t]+$/, "").length;
    for (let i = 0; i < n; i++) {
      const ch = segment[i];
      if (sQ) { if (ch === "'") sQ = false; continue; }
      if (dQ) {
        if (ch === "\\") {
          if (i === n - 1) {
            return { inSingle: sQ, inDouble: dQ, heredoc: false, trailingBackslash: true, backslashInDouble: true, cleanSegment: segment.slice(0, -1) };
          }
          i += 1;
          continue;
        }
        if (ch === '"') dQ = false;
        continue;
      }
      if (checkHeredoc && ch === "<" && i + 1 < n && segment[i + 1] === "<") {
        return { inSingle: sQ, inDouble: dQ, heredoc: true, trailingBackslash: false, backslashInDouble: false, cleanSegment: segment };
      }
      if (ch === "\\") {
        if (i === rtrimLen - 1) {
          return { inSingle: sQ, inDouble: dQ, heredoc: false, trailingBackslash: true, backslashInDouble: false, cleanSegment: segment.slice(0, rtrimLen - 1) };
        }
        i += 1;
        continue;
      }
      if (ch === "'") sQ = true;
      else if (ch === '"') dQ = true;
    }
    return { inSingle: sQ, inDouble: dQ, heredoc: false, trailingBackslash: false, backslashInDouble: false, cleanSegment: segment };
  }

  static _classifyHeaderLine(stripped) {
    if (stripped.startsWith("#")) return { kind: "HYPOTHESIS", prefix: "#", rest: stripped.replace(/^#+/, "").trim() };
    const cand = stripped.startsWith("- ") || stripped.startsWith("* ") ? stripped.slice(2).trimStart() : stripped;
    const hypM = cand.match(/^(?:hypothes[ie]s|h\d+)\s*:/i);
    if (hypM) return { kind: "HYPOTHESIS", prefix: "hypothesis:", rest: cand.slice(hypM[0].length) };
    if (/^cwd:/i.test(cand)) return { kind: "CWD", prefix: "cwd:", rest: cand.slice(4) };
    if (CMD_PREFIX_RE.test(cand)) return { kind: "CMD", prefix: "cmd:", rest: cand.slice(4) };
    if (cand.startsWith(DOLLAR_CMD_PREFIX)) return { kind: "CMD", prefix: "$ ", rest: cand.slice(2) };
    const askM = cand.match(/^(?:ask|human|ui|manual):/i);
    if (askM) return { kind: "ASK", prefix: "ask:", rest: cand.slice(askM[0].length) };
    return null;
  }

  /** Lexes a [PROBE] block or envelope array fail-closed while unwrapping { lineNo, text } items. */
  static lexProbeBlock(rawBlockText = "") {
    const env = ProbeCardController._extractProbeEnvelopeLines(rawBlockText);
    if (!env.ok) return { ok: false, error: env.error, entries: [], logicalLines: [] };
    const entries = [];
    const logicalLines = [];
    let active = null;
    const stepLine = (st, rawSeg, lineNo) => {
      const wasBs = st.prevUnquotedBs;
      const seg = wasBs || st.first ? rawSeg.replace(/^[ \t]+/, "") : rawSeg;
      st.first = false;
      st.lastLine = lineNo;
      const scan = ProbeCardController._scanLineQuotes(seg, st.inSingle, st.inDouble, st.kind === "CMD" || st.kind === "CWD");
      if (scan.heredoc) {
        return `Heredoc ('<<') syntax is forbidden inside [PROBE] at line ${lineNo}; use single-command pipe-free 'cmd:' entries.`;
      }
      st.inSingle = scan.inSingle;
      st.inDouble = scan.inDouble;
      if (scan.trailingBackslash) {
        if (scan.backslashInDouble) { st.parts.push(scan.cleanSegment); st.prevUnquotedBs = false; }
        else { const stem = scan.cleanSegment.replace(/[ \t]+$/, ""); if (stem) st.parts.push(stem + " "); st.prevUnquotedBs = true; }
        st.done = false;
        return null;
      }
      st.prevUnquotedBs = false;
      if (st.inSingle || st.inDouble) { st.parts.push(seg + "\n"); st.done = false; return null; }
      st.parts.push(wasBs ? seg.replace(/[ \t]+$/, "") : seg);
      st.done = true;
      return null;
    };

    for (let idx = 0; idx < env.lines.length; idx++) {
      const rawIt = env.lines[idx];
      const line = typeof rawIt === "object" && rawIt !== null ? Number(rawIt.line ?? rawIt.lineNo) || idx + 1 : idx + 1;
      const text = typeof rawIt === "string" ? rawIt : typeof rawIt?.text === "string" ? rawIt.text : "";
      if (!active) {
        const stripped = text.trim();
        if (!stripped) continue;
        const hdr = ProbeCardController._classifyHeaderLine(stripped);
        if (!hdr) {
          return {
            ok: false,
            error: `Unprefixed or invalid line ${line} in [PROBE]: '${stripped.slice(0, 80)}'. Every entry outside open quotes or continuations must start with '#', 'cwd:', 'cmd:', '$ ', or 'ask:'.`,
            entries: [],
            logicalLines: [],
          };
        }
        if (hdr.prefix === "#") {
          if (hdr.rest) entries.push({ kind: "HYPOTHESIS", text: hdr.rest, line });
          logicalLines.push(stripped);
          continue;
        }
        active = { kind: hdr.kind, prefix: hdr.prefix, startLine: line, lastLine: line, first: true, inSingle: false, inDouble: false, prevUnquotedBs: false, done: false, parts: [] };
        const err = stepLine(active, hdr.rest, line);
        if (err) return { ok: false, error: err, entries: [], logicalLines: [] };
      } else {
        const err = stepLine(active, text, line);
        if (err) return { ok: false, error: err, entries: [], logicalLines: [] };
      }
      if (active && active.done) {
        const bodyTxt = active.parts.join("").trim();
        entries.push({ kind: active.kind, text: bodyTxt, line: active.startLine });
        logicalLines.push((active.prefix + (active.prefix.endsWith(" ") ? "" : " ") + bodyTxt).trimEnd());
        active = null;
      }
    }
    if (active) {
      const qErr = active.inSingle || active.inDouble
        ? `Unclosed ${active.inSingle ? "single" : "double"} quote in [PROBE] block (entry started at line ${active.startLine}).`
        : `Unfinished trailing backslash continuation at end of [PROBE] block (line ${active.lastLine}).`;
      return { ok: false, error: qErr, entries: [], logicalLines: [] };
    }
    return { ok: true, error: null, entries, logicalLines };
  }

  /** Parses a [PROBE] block fail-closed into cwdRel, hypotheses, and steps. */
  static parseProbeBlockText(rawBlockText = "") {
    const siblingReadPaths = ProbeCardController.extractSiblingReadPaths(rawBlockText);
    const maxSteps = Number(GemxConfig.PROBE?.MAX_STEPS) || ProbeCardController.MAX_STEPS || 24;
    const lexed = ProbeCardController.lexProbeBlock(rawBlockText);
    if (!lexed.ok) {
      return {
        ok: false, cwdRel: ".", hypotheses: [], steps: [], siblingReadPaths,
        hasCmdSteps: false, hasAskSteps: false, maxSteps, exceedsMaxSteps: false,
        lexError: lexed.error, stepCountError: null, error: lexed.error,
      };
    }

    const hypotheses = [], steps = [];
    let cwdRel = ".";
    for (const entry of lexed.entries) {
      if (entry.kind === "HYPOTHESIS") {
        if (entry.text) hypotheses.push(entry.text);
      } else if (entry.kind === "CWD") {
        cwdRel = entry.text.trim() || ".";
      } else if (entry.kind === "ASK" && entry.text) {
        steps.push({ index: steps.length + 1, kind: "ASK", raw: entry.text, tier: "HUMAN" });
      } else if (entry.kind === "CMD") {
        const cmdTxt = ProbeCardController.collapseCommandContinuations(entry.text).trim();
        if (cmdTxt) {
          steps.push({
            index: steps.length + 1, kind: "CMD", raw: cmdTxt,
            tier: CATASTROPHIC_CMD_RE.test(cmdTxt) ? "CATASTROPHIC_RISK" : "PENDING_CHECK",
          });
        }
      }
    }

    const exceedsMaxSteps = steps.length > maxSteps;
    const stepCountError = exceedsMaxSteps ? `[PROBE] block contains ${steps.length} steps (maximum ${maxSteps} per turn).` : null;
    const error = stepCountError || null;
    return {
      ok: !error, cwdRel, hypotheses, steps, siblingReadPaths,
      hasCmdSteps: steps.some((s) => s.kind === "CMD"),
      hasAskSteps: steps.some((s) => s.kind === "ASK"),
      maxSteps, exceedsMaxSteps, lexError: null, stepCountError, error,
    };
  }

  static _turnHasProbeBlock(turn) {
    if (!turn || !Array.isArray(turn.captureBlocks)) return false;
    return turn.captureBlocks.some((b) => b && (b.isProbeBlock || (Array.isArray(b.channels) && b.channels.includes("PROBE"))));
  }

  /** Computes the 1-indexed consecutive [PROBE] round number for targetTurnNumber. */
  static computeProbeRoundForTurn(turns = [], targetTurnNumber = 1) {
    if (!Array.isArray(turns) || turns.length === 0) return 1;
    let idx = turns.findIndex((t) => t && t.turnNumber === targetTurnNumber);
    if (idx === -1) idx = turns.length - 1;
    let priorConsecutive = 0;
    for (let k = idx - 1; k >= 0; k--) {
      const nextPrompt = turns[k + 1] ? String(turns[k + 1].promptText || "") : "";
      if (!ProbeCardController._turnHasProbeBlock(turns[k]) && !nextPrompt.includes("`[PROBE]` Execution Results")) break;
      priorConsecutive += 1;
    }
    return priorConsecutive + 1;
  }

  /** Hydrates Track B follow-up or round-cap directive via catalog. */
  static renderFollowupDirective(probeRound = 1, maxRounds = 1, customTemplates = null) {
    const safeRound = Math.max(1, Number(probeRound) || 1);
    const safeMax = Math.max(1, Number(maxRounds) || 1);
    const key = safeRound >= safeMax ? "probe_round_cap" : "probe_followup";
    const rawCustom = typeof customTemplates?.[key] === "string" ? customTemplates[key].trim() : "";
    const customOpt = rawCustom ? { [key]: rawCustom } : null;
    try {
      return PromptCatalog.render(
        key,
        { PROBE_ROUND: safeRound, MAX_ROUNDS: safeMax },
        { customTemplates: customOpt, strict: false }
      ).trim();
    } catch (_) {
      return PromptAttachmentInjector.renderPromptTemplate(
        key,
        { PROBE_ROUND: safeRound, MAX_ROUNDS: safeMax },
        customOpt
      );
    }
  }

  /** Formats a standalone ask-only [PROBE] reply when hodo-serve is offline. */
  static formatOfflineAskOnlyReply({ cwdRel = ".", steps = [], humanResponses = {}, gearTag = "[HIGH]", probeRound = 1, maxRounds = 3, customTemplates = null }) {
    const lines = [gearTag, `### \`[PROBE]\` Execution Results (\`cwd: ${cwdRel}\`, mode: \`manual-observation\`, round: \`${probeRound}/${maxRounds}\`)`, ""];
    for (const s of steps) {
      if (s.kind !== "ASK") continue;
      const ans = String(humanResponses[s.index] || "(No observation entered)").trim();
      lines.push(`#### ${s.index}. \`ask: ${s.raw}\` (User Observation)`, ans, "");
    }
    lines.push("---", ProbeCardController.renderFollowupDirective(probeRound, maxRounds, customTemplates), "");
    return lines.join("\n").trimEnd() + "\n";
  }

  /** Creates or updates per-block card state and fail-closed lex flags. */
  ensureCardState(block, turns = []) {
    const clampedTurn = ProbeCardController._clampTurn(block?.turnNumber, 1);
    const parsedClient = ProbeCardController.parseProbeBlockText(block?.rawText || "");
    const probeRound = ProbeCardController.computeProbeRoundForTurn(turns, clampedTurn);
    const alreadyEvaluated = this.hasAutoEvaluated(block.blockId);
    const parseErr = parsedClient.error || parsedClient.stepCountError;
    let st = this.cardStates.get(block.blockId);
    if (!st) {
      const draftCommands = {}, draftObservations = {};
      for (const s of parsedClient.steps) { if (s.kind === "CMD") draftCommands[s.index] = s.raw; else draftObservations[s.index] = ""; }
      st = {
        blockId: block.blockId, turnNumber: clampedTurn, parsedClient, serverSteps: null, probeRound,
        alreadyEvaluated, draftCommands, draftObservations, draftAutoSend: false, _draftAutoSendTouched: false,
        useSandbox: true, catastrophicBlocked: false, busy: false, status: parseErr ? "ERROR" : "IDLE",
        badgeText: parseErr ? `Error: ${parseErr}` : "", badgeTone: parseErr ? "err" : "info", resultsByIndex: {}, primaryAction: null,
      };
      this.cardStates.set(block.blockId, st);
    } else {
      Object.assign(st, { turnNumber: clampedTurn, parsedClient, probeRound, alreadyEvaluated: alreadyEvaluated || st.alreadyEvaluated });
      if (typeof st.draftAutoSend !== "boolean") st.draftAutoSend = false;
      if (parseErr && st.status === "IDLE") Object.assign(st, { status: "ERROR", badgeTone: "err", badgeText: `Error: ${parseErr}` });
      for (const s of parsedClient.steps) {
        if (s.kind === "CMD" && st.draftCommands[s.index] === undefined) st.draftCommands[s.index] = s.raw;
        else if (s.kind === "ASK" && st.draftObservations[s.index] === undefined) st.draftObservations[s.index] = "";
      }
    }
    st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st);
    return st;
  }

  /** Returns merged client+server step descriptors with live draft values and risk tiers. */
  getEffectiveSteps(blockId) {
    const st = this.cardStates.get(blockId);
    if (!st) return [];
    const serverByIdx = new Map();
    for (const ss of st.serverSteps || []) {
      if (ss && Number.isFinite(ss.index)) serverByIdx.set(ss.index, ss);
    }
    return st.parsedClient.steps.map((s) => {
      if (s.kind === "ASK") {
        return { ...s, tier: "HUMAN", reason: "Human/UI observation", draftValue: st.draftObservations[s.index] ?? "" };
      }
      const rawDraft = st.draftCommands[s.index] ?? s.raw;
      const normDraft = ProbeCardController.collapseCommandContinuations(rawDraft);
      const srv = serverByIdx.get(s.index);
      let tier = srv ? srv.tier : s.tier, reason = srv ? srv.reason : "";
      if (CATASTROPHIC_CMD_RE.test(normDraft)) {
        tier = "CATASTROPHIC_RISK";
        reason = "High-danger destructive or privilege-escalation command";
      } else if (normDraft !== s.raw && tier === "CATASTROPHIC_RISK") {
        tier = "APPROVAL_REQUIRED";
      }
      return { ...s, tier, reason, draftValue: rawDraft, result: st.resultsByIndex[s.index] || null };
    });
  }

  /** Updates the editable draft command string for a 1-indexed CMD step on blockId. */
  setDraftCommand(blockId, stepIndex, value) {
    const st = this.cardStates.get(blockId);
    if (!st) return;
    st.draftCommands[stepIndex] = ProbeCardController.collapseCommandContinuations(
      String(value ?? "")
    );
    st.catastrophicBlocked = false;
  }

  /** Updates the user observation string for a 1-indexed ASK step on blockId. */
  setDraftObservation(blockId, stepIndex, value) {
    const st = this.cardStates.get(blockId);
    if (!st) return;
    st.draftObservations[stepIndex] = String(value ?? "");
  }

  /** Sets whether interactive execution of blockId runs inside macOS Seatbelt sandbox. */
  setSandboxEnabled(blockId, enabled) {
    const st = this.cardStates.get(blockId);
    if (!st) return;
    st.useSandbox = Boolean(enabled);
  }

  _setDraftAutoSend(blockId, autoSend) {
    const st = this.cardStates.get(blockId);
    if (!st) return null;
    st.draftAutoSend = Boolean(autoSend);
    st._draftAutoSendTouched = true;
    st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st, st.draftAutoSend);
    return st;
  }

  static _collectWorkbenchCmdNodes(rootEl, out = []) {
    if (!rootEl) return out;
    const attrIdx = rootEl.getAttribute?.("data-probe-cmd-index");
    if (attrIdx !== null && attrIdx !== undefined && String(attrIdx) !== "") out.push(rootEl);
    for (const ch of rootEl.children || []) ProbeCardController._collectWorkbenchCmdNodes(ch, out);
    return out;
  }

  static _isDescendantOf(node, ancestor) {
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parentNode || cur.parentElement || null;
    }
    return false;
  }

  /** Serializes selected Diagnostic Workbench command lines verbatim for clipboard copy. */
  serializeWorkbenchCopyText(panelEl, blockId, selection = null) {
    if (!panelEl) return "";
    const cmdNodes = ProbeCardController._collectWorkbenchCmdNodes(panelEl);
    const stepMap = new Map(this.getEffectiveSteps(blockId).map((s) => [String(s.index), String(s.draftValue ?? s.raw ?? "")]));
    if (cmdNodes.length === 0 && stepMap.size === 0) return "";
    const rawSel = selection && typeof selection.toString === "function" ? String(selection.toString()).replace(/\r\n/g, "\n") : "";
    const aNode = selection?.anchorNode || null, fNode = selection?.focusNode || null;
    const singleCmd = cmdNodes.find((n) => ProbeCardController._isDescendantOf(aNode, n) && ProbeCardController._isDescendantOf(fNode, n));
    if (singleCmd) return rawSel || String(singleCmd.textContent ?? singleCmd.value ?? stepMap.get(String(singleCmd.getAttribute("data-probe-cmd-index"))) ?? "");

    let hitNodes = cmdNodes;
    if (selection && typeof selection.containsNode === "function") {
      const filtered = cmdNodes.filter((n) => selection.containsNode(n, true) || (n.parentElement && selection.containsNode(n.parentElement, true)));
      if (filtered.length > 0) hitNodes = filtered;
    } else if (aNode && fNode && aNode !== panelEl && fNode !== panelEl) {
      const iA = cmdNodes.findIndex((n) => ProbeCardController._isDescendantOf(aNode, n.parentElement || n));
      const iB = cmdNodes.findIndex((n) => ProbeCardController._isDescendantOf(fNode, n.parentElement || n));
      if (iA >= 0 && iB >= 0) hitNodes = cmdNodes.slice(Math.min(iA, iB), Math.max(iA, iB) + 1);
    }

    const entries = hitNodes.map((n) => {
      const idx = String(n.getAttribute("data-probe-cmd-index"));
      const cmd = String(n.textContent || n.value || stepMap.get(idx) || "").trim();
      return { idx, cmd };
    }).filter((e) => e.cmd.length > 0);
    if (entries.length === 0) return rawSel;
    if (rawSel && entries.every((e) => rawSel.includes(e.cmd))) return rawSel;
    if (rawSel && /#\d+\s+/.test(rawSel)) {
      const byIdx = new Map(entries.map((e) => [e.idx, e.cmd]));
      const outLines = [];
      for (const ln of rawSel.split("\n")) {
        if (ln.trim()) outLines.push(ln);
        const m = ln.match(/#(\d+)\b/);
        if (m && byIdx.has(m[1]) && !rawSel.includes(byIdx.get(m[1]))) outLines.push(byIdx.get(m[1]));
      }
      if (entries.every((e) => outLines.join("\n").includes(e.cmd))) return outLines.join("\n");
    }
    return entries.map((e) => e.cmd).join("\n");
  }

  /** Writes verbatim command plaintext to clipboardData when copying from a probe card. */
  handleWorkbenchCopyEvent(copyEvent, panelEl, blockId, doc = globalThis.document) {
    if (!copyEvent || !panelEl) return false;
    const root = typeof panelEl.getRootNode === "function" ? panelEl.getRootNode() : null;
    const sel = root?.getSelection?.() || doc?.getSelection?.() || globalThis.getSelection?.() || null;
    if (sel && sel.isCollapsed === true) return false;
    const text = this.serializeWorkbenchCopyText(panelEl, blockId, sel);
    if (!text || typeof copyEvent.clipboardData?.setData !== "function") return false;
    copyEvent.clipboardData.setData("text/plain", text);
    copyEvent.preventDefault?.();
    return true;
  }

  /** Returns true when a non-collapsed selection inside panelEl or bottomBar should defer rebuilds. */
  shouldDeferCardRebuild(panelEl, bottomBar = null, doc = globalThis.document, shadowRoot = null) {
    return SelectionGuard.hasSelectionIn([panelEl, bottomBar], doc, shadowRoot);
  }

  /** Renders a selectable red Mode B error banner with a 1-click 'Copy Error' button for blockId. */
  renderErrorBanner(doc, blockId, opts = {}) {
    const st = this.cardStates.get(blockId);
    const errTxt = st && (st.status === "ERROR" || st.badgeTone === "err") ? String(st.badgeText || "").trim() : "";
    return errTxt ? SelectionGuard.buildErrorBanner(doc, errTxt, { ...opts, bannerAttr: "data-gemx-probe-err", bannerId: blockId }) : null;
  }

  /** Returns true when a newly settled [PROBE] block on the last turn should auto-evaluate. */
  shouldAutoEvaluateBlock(turn, block, isLastTurn, bridgeOnline, compactedDetected) {
    if (!isLastTurn || !turn || turn.isStreaming || !block || block.allTagsClosed === false) return false;
    if (compactedDetected || this.hasAutoEvaluated(block.blockId)) return false;
    if (typeof this.isYoloTabOwned === "function" && this.isYoloTabOwned(turn)) return false;
    if (SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, [turn])) return false;
    const st = this.ensureCardState(block, [turn]);
    if (st.busy || !st.parsedClient.ok || st.parsedClient.exceedsMaxSteps) return false;
    return (!st.parsedClient.hasCmdSteps && st.parsedClient.hasAskSteps) || Boolean(bridgeOnline);
  }

  static _clampTurn(rawTurn, fallback = 1) {
    const fb = Number.isFinite(Number(fallback)) && Number(fallback) >= 1 ? Math.trunc(Number(fallback)) : 1;
    if (rawTurn === null || rawTurn === undefined || typeof rawTurn === "boolean") return fb;
    const n = Math.trunc(Number(rawTurn));
    return Number.isFinite(n) && n >= 1 ? n : fb;
  }

  static _normalizePackSpecTurn(spec, turnNum, replyText = "") {
    const oldName = String(spec?.name || spec?.upload_name || "");
    const m = oldName.match(/^((?:read|probe|discovery)_t)0(_[0-9a-f]{6}\.txt)$/i);
    if (!m) return { spec, replyText };
    const name = `${m[1]}${turnNum}${m[2]}`;
    const content = String(spec.content || "").split(`file=${oldName}`).join(`file=${name}`);
    const filePad = spec.file_pad ? { ...spec.file_pad, file_name: name } : spec.file_pad;
    const nextSpec = {
      ...spec, name, upload_name: name, content, file_pad: filePad,
      rel_path: spec.rel_path ? String(spec.rel_path).split(oldName).join(name) : `tasks/data/.packs/${name}`,
    };
    return { spec: nextSpec, replyText: String(replyText || "").split(oldName).join(name) };
  }

  _coalesceDiscoveryPacks(rawSpecs, formattedReply, turnNum, filePadId = null) {
    const cleanScope = String(this.pathScope || "/app").replace(/^\/+|\/+$/g, "").replace(/[^A-Za-z0-9_.-]+/g, "_") || "local";
    const seed = rawSpecs.map((s) => String(s.rel_path || s.upload_name || s.name || "")).join("|");
    const scope6 = GemxConfig.fnv1aHex(`${cleanScope}::${seed}`).slice(0, 6);
    const name = `discovery_t${turnNum}_${scope6}.txt`;
    const padTailRe = /\n*\[WMC-FILE-PAD\b[^\]]*\]\s*$/i;
    const parts = [], manifestFiles = [];
    let slots = null;
    for (const sp of rawSpecs) {
      const body = String(sp.content || "").replace(padTailRe, "").trim();
      if (body) parts.push(body);
      for (const mf of sp.manifest_files || []) manifestFiles.push(mf);
      if (!slots && sp.file_pad?.slots && Object.keys(sp.file_pad.slots).length > 0) slots = { ...sp.file_pad.slots };
    }
    const fpadId = /^F[1-9]\d*$/i.test(String(filePadId || "").trim())
      ? String(filePadId).trim().toUpperCase()
      : SprintDiscoveryCoalescer.resolveNextFilePadId(this.compactionGuard || this.injector?.compactionGuard);
    if (!slots) slots = { "1": scope6, "2": GemxConfig.fnv1aHex(name).slice(0, 6) };
    const slotStr = Object.entries(slots).map(([k, v]) => `${k}=${v}`).join(" ");
    const content = `# METACLAW DISCOVERY PACK\n\n${parts.join("\n\n")}\n\n[WMC-FILE-PAD id=${fpadId} file=${name}: ${slotStr}]\n`;
    let reply = String(formattedReply || "");
    for (const sp of rawSpecs) if (sp.name) reply = reply.split(sp.name).join(name);
    const spec = {
      name, upload_name: name, rel_path: `tasks/data/.packs/${name}`, mime_type: "text/plain",
      packed: true, bytes: GemxConfig.utf8ByteLength(content), lines: content.split("\n").length - 1,
      sha256_12: (GemxConfig.fnv1aHex(content) + scope6).slice(0, 12), content,
      manifest_files: manifestFiles, file_pad: { file_id: fpadId, file_name: name, slots },
    };
    return { specs: [spec], formattedReply: reply };
  }

  _prepareTurnReadCoalescing(block, turns = [], effOpts = {}, st = null) {
    const turnObj = effOpts?.turn || (Array.isArray(turns)
      ? turns.find((t) => t && Number(t.turnNumber) === Number(block?.turnNumber)) || (turns.length === 1 ? turns[0] : null)
      : null);
    const baseBlocks = Array.isArray(turnObj?.captureBlocks) && turnObj.captureBlocks.length > 0 ? turnObj.captureBlocks : [];
    const blocks = !block || baseBlocks.includes(block) ? baseBlocks : [...baseBlocks, block];
    const readBlocks = [], rawPaths = Array.isArray(effOpts?.readFiles) ? [...effOpts.readFiles] : [];
    for (const b of blocks) {
      if (!b) continue;
      const hasProbe = Boolean(b.isProbeBlock) || (Array.isArray(b.channels) && b.channels.includes("PROBE")) || PROBE_OPEN_LINE_RE.test(String(b.rawText || ""));
      const hasRead = Boolean(b.hasReadBlock) || (Array.isArray(b.channels) && b.channels.includes("READ")) || /^\s*\[READ(?:\s*:|\s|\])/im.test(String(b.rawText || ""));
      const extracted = hasProbe || b === block
        ? ProbeCardController.extractSiblingReadPaths(b.rawText || "")
        : hasRead
        ? (Array.isArray(b.readPaths) && b.readPaths.length > 0 ? b.readPaths : GemxConfig.parseReadPaths(b.rawText || ""))
        : [];
      if (hasRead || extracted.length > 0) readBlocks.push(b);
      rawPaths.push(...extracted);
    }
    const readCtrl = effOpts?.readController || this.readController || null;
    for (const rb of readBlocks) if (rb?.blockId) readCtrl?.markEvaluated?.(rb.blockId);
    if (st) st.siblingReadBlocks = readBlocks;
    return Array.from(new Set(rawPaths.map((p) => String(p || "").trim()).filter(Boolean))).slice(0, Number(GemxConfig.SPRINT?.MAX_READ_FILES) || 12);
  }

  async _resolveProbeReplyAndSpecs(block, resData, effOpts, compactionGuard) {
    const turnNum = ProbeCardController._clampTurn(effOpts?.turnNumber ?? block?.turnNumber, 1);
    const filePadId = effOpts?.filePadId || SprintDiscoveryCoalescer.resolveNextFilePadId(compactionGuard);
    const sib = await this._prependSiblingReadSlices(block, resData.formatted_reply, {
      ...effOpts, turnNumber: turnNum, filePadId, coalescedRead: Boolean(resData.coalesced_read), siblingReadPaths: effOpts?.siblingReadPaths,
    });
    let reply = sib.formattedReply;
    const normList = (arr) => (Array.isArray(arr) ? arr.filter(Boolean) : []).map((sp) => {
      const n = ProbeCardController._normalizePackSpecTurn(sp, turnNum, reply);
      reply = n.replyText;
      return n.spec;
    });
    const rSpecs = normList(sib.readData?.file_specs), pSpecs = normList(resData.file_specs);
    const seen = new Set(), uniqueRaw = [];
    for (const sp of [...rSpecs, ...pSpecs]) {
      const k = String(sp.rel_path || sp.upload_name || sp.name || "").toLowerCase();
      if (!k || !seen.has(k)) { if (k) seen.add(k); uniqueRaw.push(sp); }
    }
    const hookOpts = { injector: this.injector || null, compactionGuard };
    if (uniqueRaw.length > 1) {
      const merged = this._coalesceDiscoveryPacks(uniqueRaw, reply, turnNum, filePadId);
      const files = [...(sib.readData?.files || []), ...(resData.files || resData.read_files || [])];
      return { formattedReply: merged.formattedReply, fileSpecs: SprintBatchHydrator.extractReadPackSpecs({ packed: true, files, file_specs: merged.specs }, hookOpts) };
    }
    const outSpecs = [];
    if (sib.readData) outSpecs.push(...SprintBatchHydrator.extractReadPackSpecs({ ...sib.readData, file_specs: rSpecs }, hookOpts));
    const pData = { ...resData, files: resData.files || resData.read_files || [], file_specs: pSpecs };
    for (const sp of SprintBatchHydrator.extractReadPackSpecs(pData, hookOpts)) if (!outSpecs.some((x) => (x.name || "") === (sp.name || ""))) outSpecs.push(sp);
    return { formattedReply: reply, fileSpecs: outSpecs };
  }

  async _prependSiblingReadSlices(block, formattedProbeReply, opts = {}) {
    const probeRaw = String(formattedProbeReply || "");
    if (opts?.coalescedRead) return { formattedReply: probeRaw, readData: null };
    const readPaths = Array.isArray(opts?.siblingReadPaths) ? opts.siblingReadPaths : ProbeCardController.extractSiblingReadPaths(block?.rawText || "");
    if (readPaths.length === 0 || typeof this.bridge?.readFiles !== "function") return { formattedReply: probeRaw, readData: null };
    const turnNumber = ProbeCardController._clampTurn(opts?.turnNumber ?? block?.turnNumber, 1);
    const filePadId = opts?.filePadId || SprintDiscoveryCoalescer.resolveNextFilePadId(opts?.compactionGuard || this.compactionGuard || this.injector?.compactionGuard);
    let readSection = "", readData = null;
    try {
      const rRes = await this.bridge.readFiles({ files: readPaths.slice(0, GemxConfig.SPRINT.MAX_READ_FILES), turnNumber, chatScope: this.pathScope, file_pad_id: filePadId });
      if (rRes?.ok && rRes.data) {
        readData = rRes.data;
        readSection = rRes.data.formatted_reply ? String(rRes.data.formatted_reply).trim() : `### \`[READ]\` Request Error\n- ${rRes.data.error || rRes.error || "Failed to read requested workspace slice(s)."}`;
      } else {
        readSection = `### \`[READ]\` Request Error\n- ${rRes?.data?.error || rRes?.error || "Failed to read requested workspace slice(s)."}`;
      }
    } catch (err) {
      readSection = `### \`[READ]\` Request Error\n- ${err?.message || String(err)}`;
    }
    const gearTag = GemxConfig.parsePromptGearTag(probeRaw);
    const formattedReply = gearTag !== "NONE" ? `[${gearTag}]\n${readSection}\n\n${GemxConfig.stripLeadingGearTag(probeRaw)}` : `${readSection}\n\n${probeRaw}`;
    return { formattedReply, readData };
  }

  /** Evaluates an allowlisted read-only [PROBE] block via POST /probe. */
  async evaluateAutoProbe(block, turns = [], onNotify = null, opts = {}) {
    if (onNotify && typeof onNotify === "object" && (!opts || Object.keys(opts).length === 0)) {
      opts = onNotify;
      onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    }
    const effOpts = opts && typeof opts === "object" ? opts : {};
    const autoSend = Boolean(effOpts.autoSend), gearTag = String(effOpts.gearTag || "[HIGH]").trim() || "[HIGH]";
    const turnNum = ProbeCardController._clampTurn(effOpts.turnNumber ?? block?.turnNumber, 1);
    const st = this.ensureCardState(block, turns);
    const siblingReadPaths = this._prepareTurnReadCoalescing(block, turns, effOpts, st);
    const effectiveRound = Number.isFinite(effOpts.probeRound) && effOpts.probeRound >= 1 ? effOpts.probeRound : st.probeRound;
    const isSprintOrYolo = Boolean(effOpts.isSprintTurn || this.sprintController?.isRunning?.() || this.isYoloTabOwned?.(turns[turns.length - 1]) || SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, turns));
    const effectiveMaxRounds = Number.isFinite(effOpts.maxRounds) && effOpts.maxRounds >= 1 ? effOpts.maxRounds : (this._explicitMaxRounds || (isSprintOrYolo ? (GemxConfig.UI.MAX_AUTO_PROBE_ROUNDS || 1) : 5));
    const filePadId = SprintDiscoveryCoalescer.resolveNextFilePadId(effOpts.compactionGuard || this.compactionGuard || this.injector?.compactionGuard);
    st.probeRound = effectiveRound;
    this.markEvaluated(block.blockId); st.alreadyEvaluated = true;

    const clientErr = st.parsedClient.error || st.parsedClient.stepCountError;
    if (clientErr) {
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${clientErr}` });
      return { ok: false, autoStaged: false, autoSent: false, sent: false, exceedsMaxSteps: Boolean(st.parsedClient.exceedsMaxSteps), lexError: st.parsedClient.lexError || null, error: st.badgeText };
    }
    if (effectiveRound > effectiveMaxRounds) {
      Object.assign(st, { busy: false, status: "CAP_PAUSED", badgeTone: "warn", badgeText: `⏸️ Probe round cap (${effectiveMaxRounds}/${effectiveMaxRounds}) reached - click ${autoSend ? "Run & Send" : "Run & Stage"} if you want an extra round` });
      if (typeof onNotify === "function") onNotify(`⏸️ Auto-Probe paused at ${effectiveMaxRounds}/${effectiveMaxRounds} rounds on Turn #${turnNum}.`);
      return { autoStaged: false, autoSent: false, capPaused: true };
    }
    if (!st.parsedClient.hasCmdSteps && st.parsedClient.hasAskSteps) {
      Object.assign(st, { busy: false, status: "AWAITING_INPUT", badgeTone: "warn", badgeText: `⏸️ Enter your UI observation below & click ${autoSend ? "Run & Send" : "Run & Stage"}` });
      return { autoStaged: false, autoSent: false, awaitingInput: true };
    }
    if (!this.bridge) {
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: "gemclaw bridge offline - run make gemclaw-serve" });
      return { autoStaged: false, autoSent: false, error: st.badgeText };
    }

    Object.assign(st, { busy: true, status: "RUNNING", badgeTone: "info", badgeText: "Checking allowlist & running read-only probe..." });
    try {
      const wrapped = FIVE_TICKS + "text\n" + String(block.rawText || "").trim() + "\n" + FIVE_TICKS + "\n";
      const res = await this.bridge.runProbe(wrapped, {
        allowNonAllowlist: false, allowCatastrophic: false, useSandbox: true, gearTag,
        probeRound: effectiveRound, maxRounds: effectiveMaxRounds, turnNumber: turnNum, chatScope: this.pathScope,
        file_pad_id: filePadId, ...(siblingReadPaths.length > 0 ? { readFiles: siblingReadPaths } : {}),
      });
      if (res.ok && res.data && res.data.formatted_reply) {
        return await this._completeOnlineProbeExecution(block, st, res, { effOpts: { ...effOpts, siblingReadPaths, filePadId }, gearTag, effectiveRound, effectiveMaxRounds, autoSend, onNotify, isAuto: true });
      }
      if (res.status === 422 && res.data && res.data.requires_interaction) {
        if (res.data.parsed && Array.isArray(res.data.parsed.steps)) st.serverSteps = res.data.parsed.steps;
        Object.assign(st, { busy: false, status: "AWAITING_APPROVAL", badgeTone: "warn", badgeText: `⏸️ Review command(s) / observation(s) below & click ${autoSend ? "Run & Send" : "Run & Stage"}` });
        return { autoStaged: false, autoSent: false, awaitingInput: true, data: res.data };
      }
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${(res.data && res.data.error) || res.error || "Probe failed"}` });
      return { autoStaged: false, autoSent: false, error: st.badgeText };
    } catch (err) {
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${err?.message || String(err)}` });
      return { autoStaged: false, autoSent: false, error: st.badgeText };
    }
  }

  async _completeOnlineProbeExecution(block, st, res, ctx) {
    const { effOpts, gearTag, effectiveRound, effectiveMaxRounds, autoSend, onNotify, isAuto } = ctx;
    const compactionGuard = effOpts?.compactionGuard || this.compactionGuard || this.injector?.compactionGuard || null;
    const { formattedReply, fileSpecs } = await this._resolveProbeReplyAndSpecs(block, res.data, effOpts, compactionGuard);
    const readCtrl = effOpts?.readController || this.readController || null;
    st.lastFileSpecs = fileSpecs.slice();
    st.resultsByIndex = {};
    for (const r of res.data.results || []) st.resultsByIndex[r.index] = r;
    if (res.data.parsed && Array.isArray(res.data.parsed.steps)) st.serverSteps = res.data.parsed.steps;
    const modeNote = res.data.sandbox_mode || (st.useSandbox ? "sandbox" : "host");
    if (autoSend) {
      const sendRes = await this._dispatchAutoSendReply(formattedReply, gearTag, effOpts, fileSpecs);
      st.busy = false;
      if (!isAuto) st.catastrophicBlocked = false;
      if (!sendRes.ok) {
        st.status = sendRes.quotaDowngraded ? "QUOTA_HALT" : "ERROR";
        st.badgeTone = sendRes.quotaDowngraded ? "warn" : "err";
        st.badgeText = sendRes.quotaDowngraded ? `⚠️ Quota/Gear mismatch (${sendRes.activeSummary || "Fast/Low"}): probe reply held unsent.` : `Auto-send error: ${sendRes.error}`;
        return { ok: false, ...(isAuto ? { autoStaged: false } : {}), autoSent: false, sent: false, statusCode: sendRes.statusCode || null, quotaDowngraded: Boolean(sendRes.quotaDowngraded), error: st.badgeText, fileSpecs, data: res.data, sendResult: sendRes.relayResult };
      }
      const baseline = sendRes.relayResult?.baseline || null;
      const foNotice = InteractivePickerFailOpenPolicy.formatCardNotice("PROBE", sendRes, { gear: gearTag, prompt: formattedReply });
      st.status = isAuto ? "SENT_AUTO" : "SENT_MANUAL";
      st.badgeTone = "ok";
      st.badgeText = foNotice ? `⚠️ Executed & sent reply (picker unverified, Round ${effectiveRound}/${effectiveMaxRounds})` : (isAuto ? `✅ Auto-ran in read-only sandbox & sent reply (Round ${effectiveRound}/${effectiveMaxRounds})` : `✅ Executed (${modeNote}) & sent reply (Round ${effectiveRound}/${effectiveMaxRounds})`);
      st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st, true);
      readCtrl?._markCoalescedWithProbe?.(st.siblingReadBlocks, st.status, true);
      if (typeof onNotify === "function") onNotify(foNotice || (isAuto ? `🔬 Auto-sent [PROBE] results (Round ${effectiveRound}/${effectiveMaxRounds}).` : `🔬 Executed [PROBE] & sent results (Round ${effectiveRound}/${effectiveMaxRounds}).`), false);
      const foMeta = sendRes.failOpenUnverified ? { failOpenUnverified: true, pickerWarning: sendRes.pickerWarning } : {};
      this._notifyProbeCompleted(effOpts, { block, auto: isAuto, ...(isAuto ? { autoStaged: false } : {}), autoSent: true, sent: true, ...foMeta, baseline, status: st.status, formattedReply, fileSpecs, gearTag, data: res.data });
      return { ok: true, ...(isAuto ? { autoStaged: false } : {}), autoSent: true, sent: true, ...foMeta, baseline, formattedReply, fileSpecs, data: res.data };
    }
    if (fileSpecs.length > 0 && typeof this.injector?.stageSpecsInComposer === "function") await this.injector.stageSpecsInComposer(fileSpecs, formattedReply);
    else if (typeof this.injector?.stageRetryPromptInComposer === "function") await this.injector.stageRetryPromptInComposer(formattedReply);
    else if (typeof this.injector?.stageSpecsInComposer === "function") await this.injector.stageSpecsInComposer(fileSpecs, formattedReply);
    st.busy = false;
    if (!isAuto) st.catastrophicBlocked = false;
    st.status = isAuto ? "STAGED_AUTO" : "STAGED_MANUAL";
    st.badgeTone = "ok";
    st.badgeText = isAuto ? `✅ Auto-ran in read-only sandbox & staged in composer (Round ${effectiveRound}/${effectiveMaxRounds})` : `✅ Executed (${modeNote}) & staged in composer (Round ${effectiveRound}/${effectiveMaxRounds})`;
    st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st, false);
    readCtrl?._markCoalescedWithProbe?.(st.siblingReadBlocks, st.status, false);
    if (typeof onNotify === "function") onNotify(isAuto ? `🔬 Staged [PROBE] results (Round ${effectiveRound}/${effectiveMaxRounds}) in prompt box — review & press Enter.` : "🔬 Executed [PROBE] & staged results in prompt box — review & press Enter.");
    this._notifyProbeCompleted(effOpts, { block, auto: isAuto, ...(isAuto ? { autoStaged: true } : {}), autoSent: false, sent: false, status: st.status, formattedReply, fileSpecs, gearTag, data: res.data });
    return { ok: true, ...(isAuto ? { autoStaged: true } : {}), autoSent: false, sent: false, formattedReply, fileSpecs, data: res.data };
  }

  async _runOfflineAskOnlyProbe(block, st, effOpts, gearTag, effectiveRound, effectiveMaxRounds, autoSend, onNotify) {
    const reply = ProbeCardController.formatOfflineAskOnlyReply({
      cwdRel: st.parsedClient.cwdRel, steps: st.parsedClient.steps, humanResponses: st.draftObservations,
      gearTag, probeRound: effectiveRound, maxRounds: effectiveMaxRounds, customTemplates: this.injector?.promptTemplates || null,
    });
    if (autoSend) {
      st.busy = true;
      const sendRes = await this._dispatchAutoSendReply(reply, gearTag, effOpts);
      st.busy = false;
      if (!sendRes.ok) {
        st.status = sendRes.quotaDowngraded ? "QUOTA_HALT" : "ERROR";
        st.badgeTone = sendRes.quotaDowngraded ? "warn" : "err";
        st.badgeText = sendRes.quotaDowngraded ? `⚠️ Quota/Gear mismatch (${sendRes.activeSummary || "Fast/Low"}): observation held unsent.` : `Auto-send error: ${sendRes.error}`;
        return { ok: false, offlineAskOnly: true, autoSent: false, sent: false, statusCode: sendRes.statusCode || null, quotaDowngraded: Boolean(sendRes.quotaDowngraded), error: st.badgeText };
      }
      st.status = "SENT_MANUAL";
      st.badgeTone = "ok";
      st.badgeText = `✅ Observation sent (Round ${effectiveRound}/${effectiveMaxRounds})`;
      st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st, true);
      if (typeof onNotify === "function") onNotify(`🔬 Sent [PROBE] observation (Round ${effectiveRound}/${effectiveMaxRounds}).`);
      this._notifyProbeCompleted(effOpts, { block, auto: false, offlineAskOnly: true, autoSent: true, sent: true, status: st.status, formattedReply: reply, gearTag });
      return { ok: true, offlineAskOnly: true, autoSent: true, sent: true, formattedReply: reply };
    }
    if (typeof this.injector?.stageRetryPromptInComposer === "function") await this.injector.stageRetryPromptInComposer(reply);
    st.status = "STAGED_MANUAL";
    st.badgeTone = "ok";
    st.badgeText = `✅ Observation staged in composer (Round ${effectiveRound}/${effectiveMaxRounds})`;
    st.primaryAction = ProbeCardController.formatPrimaryButtonLabel(st, false);
    this._notifyProbeCompleted(effOpts, { block, auto: false, offlineAskOnly: true, autoSent: false, sent: false, status: st.status, formattedReply: reply, gearTag });
    return { ok: true, offlineAskOnly: true, autoSent: false, sent: false, formattedReply: reply };
  }

  /** Runs reviewed commands or observations interactively via POST /probe. */
  async runInteractiveProbe(block, turns = [], opts = {}, onNotify = null) {
    const effOpts = opts && typeof opts === "object" ? opts : {};
    const st = this.ensureCardState(block, turns);
    const siblingReadPaths = this._prepareTurnReadCoalescing(block, turns, effOpts, st);
    this.markEvaluated(block.blockId); st.alreadyEvaluated = true;

    const clientErr = st.parsedClient.error || st.parsedClient.stepCountError;
    if (clientErr) {
      Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${clientErr}` });
      return { ok: false, autoSent: false, sent: false, exceedsMaxSteps: Boolean(st.parsedClient.exceedsMaxSteps), lexError: st.parsedClient.lexError || null, error: st.badgeText };
    }

    const bridgeOnline = Boolean(effOpts.bridgeOnline), allowCatastrophic = Boolean(effOpts.allowCatastrophic);
    const autoSend = effOpts.autoSend !== undefined ? Boolean(effOpts.autoSend) : Boolean(st.draftAutoSend);
    const gearTag = String(effOpts.gearTag || "[HIGH]").trim() || "[HIGH]";
    const turnNum = ProbeCardController._clampTurn(effOpts.turnNumber ?? block?.turnNumber, 1);
    const effectiveRound = Number.isFinite(effOpts.probeRound) && effOpts.probeRound >= 1 ? effOpts.probeRound : st.probeRound;
    const isSprintOrYolo = Boolean(effOpts.isSprintTurn || this.sprintController?.isRunning?.() || this.isYoloTabOwned?.(turns[turns.length - 1]) || SprintDiscoveryCoalescer.ownsYoloTab(this.sprintController, turns));
    const effectiveMaxRounds = Number.isFinite(effOpts.maxRounds) && effOpts.maxRounds >= 1 ? effOpts.maxRounds : (this._explicitMaxRounds || (isSprintOrYolo ? (GemxConfig.UI.MAX_AUTO_PROBE_ROUNDS || 1) : 5));
    const filePadId = SprintDiscoveryCoalescer.resolveNextFilePadId(effOpts.compactionGuard || this.compactionGuard || this.injector?.compactionGuard);
    st.probeRound = effectiveRound;

    const normalizedApproved = {};
    for (const [stepKey, rawVal] of Object.entries(st.draftCommands || {})) normalizedApproved[stepKey] = ProbeCardController.collapseCommandContinuations(String(rawVal ?? "")).trim();
    const activeCmdCount = st.parsedClient.steps.filter((s) => s.kind === "CMD" && String(normalizedApproved[s.index] || "").length > 0).length;
    if ((!this.bridge || !bridgeOnline) && activeCmdCount === 0 && st.parsedClient.hasAskSteps) {
      try { return await this._runOfflineAskOnlyProbe(block, st, effOpts, gearTag, effectiveRound, effectiveMaxRounds, autoSend, onNotify); }
      catch (err) { Object.assign(st, { busy: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${err?.message || String(err)}` }); return { ok: false, offlineAskOnly: true, autoSent: false, sent: false, error: st.badgeText }; }
    }
    if (!this.bridge || !bridgeOnline) {
      Object.assign(st, { status: "ERROR", badgeTone: "err", badgeText: "gemclaw bridge offline - run make gemclaw-serve first" });
      return { ok: false, offline: true, sent: false };
    }

    Object.assign(st, { busy: true, status: "RUNNING", badgeTone: "info", badgeText: st.useSandbox ? "Running in read-only sandbox..." : "Running unsandboxed (user-approved)..." });
    try {
      const wrapped = FIVE_TICKS + "text\n" + String(block.rawText || "").trim() + "\n" + FIVE_TICKS + "\n";
      const res = await this.bridge.runProbe(wrapped, {
        allowNonAllowlist: true, allowCatastrophic, approvedCommands: normalizedApproved,
        humanResponses: { ...st.draftObservations }, useSandbox: st.useSandbox, gearTag,
        probeRound: effectiveRound, maxRounds: effectiveMaxRounds, turnNumber: turnNum, chatScope: this.pathScope,
        file_pad_id: filePadId, ...(siblingReadPaths.length > 0 ? { readFiles: siblingReadPaths } : {}),
      });
      if (res.status === 422 && res.data && res.data.overall_tier === "CATASTROPHIC_RISK") {
        Object.assign(st, { busy: false, catastrophicBlocked: true, status: "ERROR", badgeTone: "err", badgeText: res.data.error || "High-risk command blocked - edit command or confirm override" });
        return { ok: false, catastrophicBlocked: true, sent: false };
      }
      if (!res.ok || !res.data || !res.data.formatted_reply) {
        Object.assign(st, { busy: false, catastrophicBlocked: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${(res.data && res.data.error) || res.error || "Probe failed"}` });
        return { ok: false, sent: false, error: st.badgeText };
      }
      return await this._completeOnlineProbeExecution(block, st, res, { effOpts: { ...effOpts, siblingReadPaths, filePadId }, gearTag, effectiveRound, effectiveMaxRounds, autoSend, onNotify, isAuto: false });
    } catch (err) {
      Object.assign(st, { busy: false, catastrophicBlocked: false, status: "ERROR", badgeTone: "err", badgeText: `Error: ${err?.message || String(err)}` });
      return { ok: false, autoSent: false, sent: false, error: st.badgeText };
    }
  }
}
