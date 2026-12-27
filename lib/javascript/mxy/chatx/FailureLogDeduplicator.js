/** Deterministic SHA-12 failure-log deduplicator across composer staging, uploads, and KvCacheLedger. */

import { GeminiPageRuntime } from "../core/chromex/GeminiPageRuntime.js";
import { KvCacheLedger } from "./KvCacheLedger.js";

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const UTF8_ENCODER = new TextEncoder();
const LOG_FILENAME_RE = /(?:^|[_/])last_test_output(?:[_.-]|$)|sprint_fail_|test_fail/i;

function rotr32(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function extractEntrySha12(entry) {
  if (!entry || typeof entry !== "object") return "";
  const raw = entry.logSha12 || entry.sha256_12 || entry.sha12 || "";
  if (raw) return String(raw).trim().toLowerCase().slice(0, 12);
  if (typeof entry.content === "string" && entry.content.length > 0) {
    return FailureLogDeduplicator.computeLogSha12(entry.content);
  }
  return "";
}

function extractEntryFileName(entry) {
  if (!entry || typeof entry !== "object") return "";
  return String(entry.uploadName || entry.name || entry.safeName || entry.chipName || "").trim();
}

/** Computes 12-hex SHA-256 failure-log digests and deduplicates attachments per chat scope. */
export class FailureLogDeduplicator {
  /** Initializes optional chat-scoped composer staging state on a deduplicator instance. */
  constructor(opts = {}) {
    this.composerStagedByScope = new Map();
    this.defaultScope = String(opts.defaultScope || "/app");
  }

  /** Normalizes UTF-8 BOM and CRLF/CR line endings to LF for deterministic SHA-12 hashing. */
  static normalizeLogText(rawText = "") {
    return String(rawText ?? "")
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n");
  }

  /** Computes a synchronous 12-character lowercase hex SHA-256 digest over LF-normalized log text. */
  static computeLogSha12(rawText = "") {
    const norm = FailureLogDeduplicator.normalizeLogText(rawText);
    const bytes = UTF8_ENCODER.encode(norm);
    const bitLen = bytes.length * 8;
    const padLen = (((bytes.length + 9 + 63) >> 6) << 6);
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false);
    view.setUint32(padLen - 4, bitLen >>> 0, false);

    const h = new Uint32Array(SHA256_H0);
    const w = new Uint32Array(64);
    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0;
        const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    const hex0 = (h[0] >>> 0).toString(16).padStart(8, "0");
    const hex1 = (h[1] >>> 0).toString(16).padStart(8, "0");
    return (hex0 + hex1).slice(0, 12);
  }

  /** Returns true when an upload, composer, or KV ledger entry represents a failure log attachment. */
  static isFailureLogRecord(entry = null) {
    const name = extractEntryFileName(entry);
    if (!name) return false;
    return Boolean(entry?.isFailureLog || LOG_FILENAME_RE.test(name) || LOG_FILENAME_RE.test(String(entry?.rel_path || "")));
  }

  /** Records staged composer fileSpecs with SHA-12 digests on targetStore for scopePath. */
  static recordComposerStagedSpecs(targetStore, fileSpecs = [], scopePath = "/app") {
    if (!targetStore || typeof targetStore !== "object") return [];
    const scope = String(scopePath || "/app").trim() || "/app";
    const specs = Array.isArray(fileSpecs) ? fileSpecs : [];
    const prev = targetStore._composerStagedScope === scope && Array.isArray(targetStore._composerStagedSpecs)
      ? targetStore._composerStagedSpecs.slice()
      : [];
    for (const spec of specs) {
      if (!spec || typeof spec !== "object") continue;
      const fileName = extractEntryFileName(spec);
      if (!fileName) continue;
      const safeName = GeminiPageRuntime.toSafeUploadName(spec.safeName || fileName);
      const sha12 = extractEntrySha12(spec);
      if (!sha12) continue;
      if (!prev.some((p) => p.safeName.toLowerCase() === safeName.toLowerCase() && p.sha12 === sha12)) {
        prev.push({ fileName, safeName, stem: GeminiPageRuntime.extractUploadStem(safeName), sha12, scope });
      }
    }
    targetStore._composerStagedScope = scope;
    targetStore._composerStagedSpecs = prev;
    return prev;
  }

  /** Clears unsent composer staging records on targetStore when scope changes or resets. */
  static clearComposerStagedSpecs(targetStore, scopePath = null) {
    if (!targetStore || typeof targetStore !== "object") return;
    if (scopePath === null || targetStore._composerStagedScope === scopePath) {
      targetStore._composerStagedSpecs = [];
      targetStore._composerStagedScope = null;
    }
  }

  /** Extracts visible attachment chip labels from Gemini's composer input container when mounted. */
  static inspectComposerDomChips(doc = null) {
    if (!doc || typeof doc.querySelector !== "function") return null;
    const zone = doc.querySelector("input-container, .input-area-container, .input-area, rich-textarea");
    if (!zone || typeof zone.querySelectorAll !== "function") return null;
    const btns = Array.from(zone.querySelectorAll('button[aria-label*="Remove" i], [aria-label*="Remove file" i]'));
    return btns.map((b) => String(b.getAttribute?.("aria-label") || b.textContent || "").toLowerCase().trim()).filter(Boolean);
  }

  /** Searches active composer staging records (and optional live DOM chip tray) for sha12. */
  static findMatchInComposer(sha12, { composerSpecs = null, injector = null, scopePath = null, doc = null } = {}) {
    if (!sha12) return null;
    const effScope = scopePath || (typeof injector?.pathScopeGetter === "function" ? injector.pathScopeGetter() : null);
    const list = Array.isArray(composerSpecs)
      ? composerSpecs
      : injector && (!effScope || injector._composerStagedScope === effScope) && Array.isArray(injector._composerStagedSpecs)
      ? injector._composerStagedSpecs
      : [];
    if (list.length === 0) return null;
    const domChips = doc ? FailureLogDeduplicator.inspectComposerDomChips(doc) : null;
    for (const item of list) {
      const itemSha = item?.sha12 || extractEntrySha12(item);
      if (itemSha !== sha12) continue;
      const fileName = item.fileName || extractEntryFileName(item);
      const safeName = item.safeName || GeminiPageRuntime.toSafeUploadName(fileName);
      const stem = item.stem || GeminiPageRuntime.extractUploadStem(safeName);
      if (Array.isArray(domChips) && !domChips.some((lbl) => GeminiPageRuntime.doesChipEntryMatchSpec(lbl, { safeName, stem }))) {
        continue;
      }
      return { fileName, safeName, sha12, source: "composer" };
    }
    return null;
  }

  /** Searches same-chat PromptAttachmentInjector uploadEvents for a matching sha256_12 digest. */
  static findMatchInUploadRegistry(sha12, uploadedRegistry = null) {
    const events = Array.isArray(uploadedRegistry?.uploadEvents) ? uploadedRegistry.uploadEvents : [];
    for (const ev of events) {
      if (extractEntrySha12(ev) !== sha12) continue;
      const fileName = extractEntryFileName(ev);
      if (!fileName) continue;
      return {
        fileName,
        safeName: ev.safeName || GeminiPageRuntime.toSafeUploadName(fileName),
        sha12,
        source: "upload_registry",
      };
    }
    return null;
  }

  /** Searches non-compacted KvCacheLedger files and conversation turn chips for sha12. */
  static findMatchInKvLedger(sha12, { kvLedger = null, turns = null, workspaceFiles = [], uploadedRegistry = null } = {}) {
    if (!sha12) return null;
    const effLedger = kvLedger || (
      Array.isArray(turns) && turns.length > 0
        ? KvCacheLedger.computeLedger(turns, workspaceFiles, uploadedRegistry)
        : null
    );
    if (!effLedger) return null;
    const compacted = Boolean(effLedger.compactedDetected);
    const minTurn = compacted ? (Number(effLedger.compactedAtTurn) || Infinity) : 1;
    const events = Array.isArray(uploadedRegistry?.uploadEvents) ? uploadedRegistry.uploadEvents : [];

    if (Array.isArray(effLedger.kvFiles)) {
      for (const kf of effLedger.kvFiles) {
        if (!kf || kf.evicted || kf.status === "COMPACTED" || kf.status === "EVICTED") continue;
        if (Number.isFinite(kf.uploadedTurn) && kf.uploadedTurn < minTurn) continue;
        const fileName = extractEntryFileName(kf);
        if (!fileName) continue;
        let resolvedName = fileName;
        let kfSha = extractEntrySha12(kf);
        if (events.length > 0 && (!kfSha || /(?:\.\.\.|\u2026)/.test(resolvedName))) {
          const matchedEv = events.find((ev) => {
            const safeName = ev.safeName || GeminiPageRuntime.toSafeUploadName(extractEntryFileName(ev));
            const stem = GeminiPageRuntime.extractUploadStem(safeName);
            return GeminiPageRuntime.doesChipEntryMatchSpec(fileName.toLowerCase(), { safeName, stem });
          });
          if (matchedEv) {
            if (!kfSha) kfSha = extractEntrySha12(matchedEv);
            const fullEvName = extractEntryFileName(matchedEv);
            if (fullEvName) resolvedName = fullEvName;
          }
        }
        if (kfSha !== sha12) continue;
        return {
          fileName: resolvedName,
          safeName: GeminiPageRuntime.toSafeUploadName(resolvedName),
          sha12,
          source: "kv_ledger",
        };
      }
    }

    if (Array.isArray(turns) && turns.length > 0) {
      for (const turn of turns) {
        if (!turn || (Number.isFinite(turn.turnNumber) && turn.turnNumber < minTurn)) continue;
        for (const chip of turn.attachedChips || []) {
          const hit = events.find((ev) => {
            if (extractEntrySha12(ev) !== sha12) return false;
            const safeName = ev.safeName || GeminiPageRuntime.toSafeUploadName(extractEntryFileName(ev));
            const stem = GeminiPageRuntime.extractUploadStem(safeName);
            return GeminiPageRuntime.doesChipEntryMatchSpec(String(chip || "").toLowerCase(), { safeName, stem });
          });
          if (hit) {
            const fn = extractEntryFileName(hit);
            return { fileName: fn, safeName: hit.safeName || GeminiPageRuntime.toSafeUploadName(fn), sha12, source: "kv_ledger" };
          }
        }
      }
    }
    return null;
  }

  /** Resolves whether rawLogText is already staged in composer or attached in the active chat. */
  static findExistingLogAttachment(rawLogText = "", sources = {}) {
    const norm = FailureLogDeduplicator.normalizeLogText(rawLogText);
    const sha12 = FailureLogDeduplicator.computeLogSha12(norm);
    if (!norm.trim()) return { alreadyAttached: false, sha12, fileName: "", safeName: "", source: null };

    const explicitName = String(sources?.existingLogName || "").trim();
    if (explicitName) {
      return { alreadyAttached: true, sha12, fileName: explicitName, safeName: GeminiPageRuntime.toSafeUploadName(explicitName), source: "explicit" };
    }
    const injector = sources?.injector || null;
    injector?.syncSessionScopeIfChanged?.();
    const uploadedRegistry = sources?.uploadedRegistry || injector?.uploadedRegistry || null;
    const workspaceFiles = sources?.workspaceFiles || injector?.workspaceFiles || [];
    const turns = Array.isArray(sources?.turns) ? sources.turns : (typeof injector?.getTurns === "function" ? injector.getTurns() : null);
    const kvLedger = sources?.kvLedger || (typeof injector?.getLedger === "function" ? injector.getLedger() : null);

    const compHit = FailureLogDeduplicator.findMatchInComposer(sha12, {
      composerSpecs: sources?.composerSpecs, injector, scopePath: sources?.scopePath, doc: sources?.doc || null,
    });
    if (compHit) return { alreadyAttached: true, ...compHit };

    const kvHit = FailureLogDeduplicator.findMatchInKvLedger(sha12, { kvLedger, turns, workspaceFiles, uploadedRegistry });
    if (kvHit) return { alreadyAttached: true, ...kvHit };

    const hasDomTurnTranscript = Array.isArray(turns) || Array.isArray(kvLedger?.kvFiles);
    const isCompacted = Boolean(kvLedger?.compactedDetected || (Array.isArray(turns) && turns.some((t) => t?.telemetry?.compacted)));
    if (!isCompacted && !hasDomTurnTranscript && uploadedRegistry) {
      const regHit = FailureLogDeduplicator.findMatchInUploadRegistry(sha12, uploadedRegistry);
      if (regHit) return { alreadyAttached: true, ...regHit };
    }
    return { alreadyAttached: false, sha12, fileName: "", safeName: "", source: null };
  }

  /** Builds a deduplicated failure-log spec returning empty fileSpecs when already attached in chat. */
  static resolveFailureLogSpec({
    rawLogText = "",
    preferredName = "last_test_output.txt",
    mimeType = "text/plain",
    sources = {},
  } = {}) {
    const cleanText = String(rawLogText ?? "");
    const cleanPreferred = String(preferredName || "last_test_output.txt").trim() || "last_test_output.txt";
    const safePreferred = GeminiPageRuntime.toSafeUploadName(cleanPreferred);
    const match = FailureLogDeduplicator.findExistingLogAttachment(cleanText, sources);
    if (match.alreadyAttached && match.fileName) {
      return {
        deduplicated: true,
        sha12: match.sha12,
        fileName: match.fileName,
        safeName: match.safeName,
        source: match.source,
        fileSpec: null,
        fileSpecs: [],
      };
    }
    const fileSpec = {
      name: cleanPreferred,
      uploadName: cleanPreferred,
      safeName: safePreferred,
      content: cleanText,
      bytes: UTF8_ENCODER.encode(cleanText).byteLength,
      sha256_12: match.sha12,
      logSha12: match.sha12,
      mimeType,
    };
    return {
      deduplicated: false,
      sha12: match.sha12,
      fileName: cleanPreferred,
      safeName: safePreferred,
      source: null,
      fileSpec,
      fileSpecs: [fileSpec],
    };
  }
}
