/**
 * Streaming binary media file_spec hydrator, host-callable binder, and
 * FIFO target='new' ATTACH anti-burst serializer for GemX.
 */

import { WorkerTimer } from "../core/chromex/WorkerTimer.js";

const BINARY_MEDIA_EXT_MIMES = Object.freeze({
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
});

const B64_CHUNK_BYTES = 32769;
const _ATTACH_QUEUE_BY_OWNER = new WeakMap();
const _GLOBAL_ATTACH_SLOT = { tail: Promise.resolve(), lastCompletedAt: 0, claimSeq: 0 };

/** Hydrates /raw-file binary specs into native File Blobs and paces new-tab ATTACHes. */
export class BinaryMediaSpecHydrator {
  static DEFAULT_ANTI_BURST_MS = 8000;

  /** Bind a host function (fetch, setTimeout, rAF, atob, clipboard) to its receiver. */
  static bindHostCallable(fn, receiver = globalThis) {
    return WorkerTimer.bindHostFn(fn, receiver);
  }

  /** Return canonical MIME type for a binary media path or fallback mimeType. */
  static inferMediaMimeType(nameOrPath = "", explicitMime = "") {
    const cleanExplicit = String(explicitMime || "").split(";")[0].trim();
    if (cleanExplicit && cleanExplicit !== "application/octet-stream") {
      return cleanExplicit;
    }
    const low = String(nameOrPath || "").trim().toLowerCase();
    for (const [ext, mime] of Object.entries(BINARY_MEDIA_EXT_MIMES)) {
      if (low.endsWith(ext)) return mime;
    }
    return cleanExplicit || "application/octet-stream";
  }

  /** Return true when pathOrName ends with a supported binary media extension. */
  static isBinaryMediaPath(pathOrName = "") {
    const low = String(pathOrName || "").trim().toLowerCase();
    return Object.keys(BINARY_MEDIA_EXT_MIMES).some((ext) => low.endsWith(ext));
  }

  /** Return true when spec represents an unhydrated streaming binary file_spec. */
  static isStreamingBinarySpec(spec = null) {
    if (!spec || typeof spec !== "object") return false;
    const isBin = Boolean(spec.is_binary || spec.isBinary);
    const hasRawRoute = Boolean(
      (typeof spec.raw_url === "string" && spec.raw_url.trim()) ||
        (typeof spec.rawUrl === "string" && spec.rawUrl.trim())
    );
    return isBin || hasRawRoute;
  }

  /** Normalize a rel_path or raw_url into a canonical /raw-file?rel_path=... route. */
  static normalizeRawFileRoute(relPathOrUrl = "") {
    const raw = String(relPathOrUrl || "").trim();
    if (!raw) return "";
    if (/^https?:\/\//i.test(raw) || raw.startsWith("/raw-file")) {
      return raw;
    }
    const cleanRel = raw.replace(/^\/+/, "");
    const encoded = cleanRel
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `/raw-file?rel_path=${encoded}`;
  }

  /** Convert a binary file_spec into a slim IPC-safe descriptor without raw bytes. */
  static toLightweightDescriptor(spec = null) {
    if (typeof spec === "string") {
      const rel = spec.trim().replace(/^\/+/, "");
      if (!rel || !BinaryMediaSpecHydrator.isBinaryMediaPath(rel)) return spec;
      const leaf = rel.split("/").pop() || "media.bin";
      const mime = BinaryMediaSpecHydrator.inferMediaMimeType(rel);
      return {
        name: leaf,
        uploadName: leaf,
        safeName: leaf,
        rel_path: rel,
        raw_url: BinaryMediaSpecHydrator.normalizeRawFileRoute(rel),
        mime_type: mime,
        mimeType: mime,
        is_binary: true,
        size_bytes: 0,
        bytes: 0,
      };
    }
    if (!spec || typeof spec !== "object") return spec;
    const rel = String(spec.rel_path || spec.relPath || spec.path || "").trim().replace(/^\/+/, "");
    const rawRoute = BinaryMediaSpecHydrator.normalizeRawFileRoute(
      spec.raw_url || spec.rawUrl || rel
    );
    const hasBinBuffer =
      spec.bytes instanceof Uint8Array ||
      spec.content instanceof Uint8Array ||
      Boolean(spec.blob || spec.file);
    const isBin =
      BinaryMediaSpecHydrator.isStreamingBinarySpec(spec) ||
      BinaryMediaSpecHydrator.isBinaryMediaPath(
        rel || spec.uploadName || spec.upload_name || spec.safeName || spec.name || ""
      ) ||
      hasBinBuffer;
    if (!isBin) return spec;
    const uploadName = String(
      spec.uploadName || spec.upload_name || spec.safeName || spec.name || rel.split("/").pop() || "media.bin"
    ).trim();
    const mime = BinaryMediaSpecHydrator.inferMediaMimeType(
      uploadName || rel,
      spec.mime_type || spec.mimeType || spec.file?.type || spec.blob?.type || ""
    );
    const rawSize =
      spec.bytes instanceof Uint8Array
        ? spec.bytes.byteLength
        : spec.content instanceof Uint8Array
          ? spec.content.byteLength
          : Number(spec.size_bytes ?? spec.sizeBytes ?? spec.bytes ?? spec.file?.size ?? spec.blob?.size ?? 0) || 0;
    const sizeBytes = Math.max(0, Math.trunc(rawSize));
    const durationSec = BinaryMediaSpecHydrator._parseDurationSec(
      spec.duration_sec ?? spec.durationSec
    );
    return {
      name: String(spec.name || uploadName).trim() || uploadName,
      uploadName,
      safeName: String(spec.safeName || uploadName).trim() || uploadName,
      ...(rel ? { rel_path: rel } : {}),
      ...(rawRoute ? { raw_url: rawRoute } : {}),
      mime_type: mime,
      mimeType: mime,
      is_binary: true,
      size_bytes: sizeBytes,
      bytes: sizeBytes,
      ...(durationSec !== null ? { duration_sec: durationSec, durationSec } : {}),
      ...(spec.sha256_12 ? { sha256_12: String(spec.sha256_12) } : {}),
      ...(Array.isArray(spec.manifest_files) ? { manifest_files: spec.manifest_files } : {}),
    };
  }

  /** Strip Uint8Array, Blob, File, and base64 payloads from binary specs crossing IPC. */
  static sanitizeSpecsForIpc(fileSpecs = []) {
    if (!Array.isArray(fileSpecs) || fileSpecs.length === 0) return [];
    return fileSpecs.map((sp) => {
      if (!sp || typeof sp !== "object") return sp;
      const rel = String(sp.rel_path || sp.relPath || sp.path || "").trim();
      const hasRoute = Boolean(
        (typeof sp.raw_url === "string" && sp.raw_url.trim()) ||
          (typeof sp.rawUrl === "string" && sp.rawUrl.trim()) ||
          rel
      );
      if (hasRoute && BinaryMediaSpecHydrator.isStreamingBinarySpec(sp)) {
        return BinaryMediaSpecHydrator.toLightweightDescriptor(sp);
      }
      if (sp.bytes instanceof Uint8Array || sp.content instanceof Uint8Array || sp.blob || sp.file) {
        if (hasRoute) return BinaryMediaSpecHydrator.toLightweightDescriptor(sp);
        const { bytes, blob, file, ...rest } = sp;
        const u8 = bytes instanceof Uint8Array ? bytes : sp.content instanceof Uint8Array ? sp.content : null;
        if (u8) {
          return {
            ...rest,
            is_binary: true,
            size_bytes: u8.byteLength,
            bytes: u8.byteLength,
            encoding: "base64",
            content: BinaryMediaSpecHydrator.bytesToBase64(u8),
          };
        }
        return rest;
      }
      return sp;
    });
  }

  /** Encode Uint8Array bytes to base64 in 3-byte-aligned chunks without mid-padding. */
  static bytesToBase64(uint8Bytes, env = globalThis) {
    const u8 =
      uint8Bytes instanceof Uint8Array
        ? uint8Bytes
        : new Uint8Array(uint8Bytes || 0);
    if (u8.byteLength === 0) return "";
    const btoaFn = BinaryMediaSpecHydrator.bindHostCallable(
      env?.btoa || globalThis.btoa,
      env?.btoa ? env : globalThis
    );
    if (!btoaFn && typeof Buffer === "function") {
      return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64");
    }
    const parts = [];
    for (let offset = 0; offset < u8.byteLength; offset += B64_CHUNK_BYTES) {
      const slice = u8.subarray(offset, Math.min(u8.byteLength, offset + B64_CHUNK_BYTES));
      let bin = "";
      for (let i = 0; i < slice.length; i++) {
        bin += String.fromCharCode(slice[i]);
      }
      parts.push(btoaFn(bin));
    }
    return parts.join("");
  }

  /** Decode a base64 string into a Uint8Array using a receiver-bound host atob. */
  static base64ToBytes(b64Text = "", env = globalThis) {
    const clean = String(b64Text || "").trim();
    if (!clean) return new Uint8Array(0);
    const atobFn = BinaryMediaSpecHydrator.bindHostCallable(
      env?.atob || globalThis.atob,
      env?.atob ? env : globalThis
    );
    if (!atobFn && typeof Buffer === "function") {
      return new Uint8Array(Buffer.from(clean, "base64"));
    }
    const bin = atobFn(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  static _parseDurationSec(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === "") return null;
    const num = Number(rawVal);
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  /** Parse a fetch Response object into a binary bridge result payload. */
  static async readBinaryFetchResponse(resp) {
    if (!resp.ok) {
      const errData = typeof resp.json === "function" ? await resp.json().catch(() => ({})) : {};
      return {
        ok: false,
        status: resp.status,
        offline: false,
        data: errData,
        error: errData?.error || `HTTP ${resp.status}`,
      };
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    const mimeType = String(resp.headers?.get?.("content-type") || "application/octet-stream")
      .split(";")[0]
      .trim();
    const rawDur =
      resp.headers?.get?.("x-wmc-audio-duration-sec") ??
      resp.headers?.get?.("X-Wmc-Audio-Duration-Sec");
    const durationSec = BinaryMediaSpecHydrator._parseDurationSec(rawDur);
    return {
      ok: true,
      status: resp.status,
      offline: false,
      mimeType,
      sizeBytes: bytes.byteLength,
      ...(durationSec !== null ? { durationSec, duration_sec: durationSec } : {}),
      bytes,
      base64: BinaryMediaSpecHydrator.bytesToBase64(bytes),
      error: null,
    };
  }

  /** Normalize a direct or MV3-relayed binary /raw-file response into Uint8Array + base64. */
  static normalizeRawFetchResult(relPathOrUrl, res, opts = {}) {
    if (!res || !res.ok) return res;
    const bytes =
      res.bytes instanceof Uint8Array
        ? res.bytes
        : BinaryMediaSpecHydrator.base64ToBytes(res.base64 || "");
    const includeB64 = opts?.includeBase64 !== false;
    const durationSec = BinaryMediaSpecHydrator._parseDurationSec(res.duration_sec ?? res.durationSec);
    return {
      ...res,
      mimeType: BinaryMediaSpecHydrator.inferMediaMimeType(relPathOrUrl, res.mimeType || ""),
      sizeBytes: bytes.byteLength,
      ...(durationSec !== null ? { durationSec, duration_sec: durationSec } : {}),
      bytes,
      ...(includeB64 ? { base64: String(res.base64 || BinaryMediaSpecHydrator.bytesToBase64(bytes)) } : {}),
    };
  }

  /** Construct native Blob and File instances for a binary media payload. */
  static buildNativeFileAndBlob(uint8Bytes, fileName = "media.bin", mimeType = "", env = globalThis) {
    const u8 =
      uint8Bytes instanceof Uint8Array
        ? uint8Bytes
        : new Uint8Array(uint8Bytes || 0);
    const safeName = String(fileName || "media.bin").trim() || "media.bin";
    const effMime = BinaryMediaSpecHydrator.inferMediaMimeType(safeName, mimeType);
    const BlobCls = env?.Blob || globalThis.Blob;
    const FileCls = env?.File || globalThis.File;
    const blob = typeof BlobCls === "function" ? new BlobCls([u8], { type: effMime }) : null;
    const file =
      typeof FileCls === "function"
        ? new FileCls([blob || u8], safeName, { type: effMime, lastModified: Date.now() })
        : null;
    return { blob, file, bytes: u8, mimeType: effMime, sizeBytes: u8.byteLength };
  }

  /** Hydrate one streaming binary file_spec via bridge.fetchRawFile into File/Blob. */
  static async hydrateSingleSpec(spec, bridge, opts = {}) {
    if (!BinaryMediaSpecHydrator.isStreamingBinarySpec(spec)) return spec;
    if (opts?.descriptorOnly === true) {
      return BinaryMediaSpecHydrator.toLightweightDescriptor(spec);
    }
    const FileCls = opts.env?.File || globalThis.File;
    const BlobCls = opts.env?.Blob || globalThis.Blob;
    const hasNative =
      (typeof FileCls === "function" && spec.file instanceof FileCls) ||
      (typeof BlobCls === "function" && spec.blob instanceof BlobCls);
    const includeBase64 = opts.includeBase64 !== false;
    if (hasNative && (!includeBase64 || (spec.encoding === "base64" && spec.content))) {
      return spec;
    }
    if (!bridge || typeof bridge.fetchRawFile !== "function") {
      throw new Error("Bridge fetchRawFile unavailable for binary media hydration.");
    }
    const targetRoute =
      spec.raw_url || spec.rawUrl || spec.rel_path || spec.relPath || spec.name || "";
    const rawRes = await bridge.fetchRawFile(targetRoute, {
      timeoutMs: opts.timeoutMs,
      includeBase64,
    });
    if (!rawRes || !rawRes.ok) {
      throw new Error(rawRes?.error || `Failed to stream binary media (${targetRoute}).`);
    }
    const u8 =
      rawRes.bytes instanceof Uint8Array
        ? rawRes.bytes
        : BinaryMediaSpecHydrator.base64ToBytes(rawRes.base64 || "", opts.env);
    const uploadName = String(
      spec.uploadName || spec.upload_name || spec.safeName || spec.name || "media.bin"
    ).trim();
    const mime = BinaryMediaSpecHydrator.inferMediaMimeType(
      uploadName,
      spec.mime_type || spec.mimeType || rawRes.mimeType || ""
    );
    const native = BinaryMediaSpecHydrator.buildNativeFileAndBlob(u8, uploadName, mime, opts.env);
    const b64 = includeBase64
      ? String(rawRes.base64 || BinaryMediaSpecHydrator.bytesToBase64(u8, opts.env))
      : "";
    const durationSec = BinaryMediaSpecHydrator._parseDurationSec(
      spec.duration_sec ?? spec.durationSec ?? rawRes.duration_sec ?? rawRes.durationSec
    );
    return {
      ...spec,
      name: spec.name || uploadName,
      uploadName,
      safeName: spec.safeName || uploadName,
      mime_type: native.mimeType,
      mimeType: native.mimeType,
      size_bytes: native.sizeBytes,
      bytes: native.sizeBytes,
      ...(durationSec !== null ? { duration_sec: durationSec, durationSec } : {}),
      is_binary: true,
      blob: native.blob,
      file: native.file,
      ...(includeBase64 ? { encoding: "base64", content: b64 } : {}),
    };
  }

  /** Hydrate all streaming binary file_specs in fileSpecs while passing text specs through. */
  static async hydrateFileSpecs(fileSpecs = [], bridge = null, opts = {}) {
    if (!Array.isArray(fileSpecs) || fileSpecs.length === 0) return [];
    const out = [];
    for (const spec of fileSpecs) {
      if (!spec || typeof spec !== "object") {
        out.push(spec);
        continue;
      }
      out.push(await BinaryMediaSpecHydrator.hydrateSingleSpec(spec, bridge, opts));
    }
    return out;
  }

  static _getAttachSlot(owner) {
    if (!owner || (typeof owner !== "object" && typeof owner !== "function")) {
      return _GLOBAL_ATTACH_SLOT;
    }
    let slot = _ATTACH_QUEUE_BY_OWNER.get(owner);
    if (!slot) {
      slot = { tail: Promise.resolve(), lastCompletedAt: 0, claimSeq: 0 };
      _ATTACH_QUEUE_BY_OWNER.set(owner, slot);
    }
    return slot;
  }

  /** Queue target='new' ATTACH tasks in FIFO order across SafeTabSpawner's anti-burst window. */
  static enqueueTargetNewAttach(owner, asyncTaskFn, opts = {}) {
    const slot = BinaryMediaSpecHydrator._getAttachSlot(owner);
    const claimId =
      String(opts.claimId || "").trim() || `attach-claim-${++slot.claimSeq}-${Date.now()}`;
    const minIntervalMs = Number.isFinite(Number(opts.minIntervalMs))
      ? Math.max(0, Number(opts.minIntervalMs))
      : BinaryMediaSpecHydrator.DEFAULT_ANTI_BURST_MS;
    const nowFn =
      typeof opts.nowFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.nowFn, globalThis)
        : () => Date.now();
    const boundSetTimeout = BinaryMediaSpecHydrator.bindHostCallable(
      opts.setTimeoutFn || globalThis.setTimeout,
      globalThis
    );
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? BinaryMediaSpecHydrator.bindHostCallable(opts.sleepFn, globalThis)
        : (ms) => new Promise((r) => boundSetTimeout(r, Math.max(0, Number(ms) || 0)));

    const run = slot.tail
      .catch(() => {})
      .then(async () => {
        if (minIntervalMs > 0 && slot.lastCompletedAt > 0) {
          const elapsed = Math.max(0, nowFn() - slot.lastCompletedAt);
          if (elapsed < minIntervalMs) await sleepFn(minIntervalMs - elapsed);
        }
        try {
          return await asyncTaskFn({ claimId, cleanSlate: true, queueAcrossBurstWindow: true });
        } finally {
          slot.lastCompletedAt = nowFn();
        }
      });
    slot.tail = run.then(
      () => {},
      () => {}
    );
    return run;
  }
}
