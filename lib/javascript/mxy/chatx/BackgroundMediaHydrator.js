import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { GemxConfig } from "./GemxConfig.js";

const _ROOT_CACHE_BY_BRIDGE = new WeakMap();
const _DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/** Hydrates streaming binary /raw-file specs inside the MV3 Service Worker for MAIN-world and CDP staging. */
export class BackgroundMediaHydrator {
  static MAX_INLINE_BASE64_BYTES = 36 * 1024 * 1024;
  static STATUS_CACHE_TTL_MS = 30000;

  /** Clears the cached /status projects_root entry for a specific bridge client. */
  static clearProjectsRootCache(bridge = null) {
    if (bridge && (typeof bridge === "object" || typeof bridge === "function")) {
      _ROOT_CACHE_BY_BRIDGE.delete(bridge);
    }
  }

  /** Returns true when spec declares a fetchable /raw-file route or workspace rel_path. */
  static hasRawSource(spec) {
    if (!spec || typeof spec !== "object") return false;
    return Boolean(
      String(spec.raw_url || spec.rawUrl || spec.rel_path || spec.relPath || "").trim()
    );
  }

  /** Returns true when a non-binary text spec lost inline content but carries rel_path or rawUrl. */
  static isStrippedTextSpec(spec) {
    if (!spec || typeof spec !== "object") return false;
    if (spec.is_binary || spec.isBinary || spec.encoding === "base64") return false;
    if (typeof spec.base64 === "string" && spec.base64.length > 0) return false;
    if (typeof spec.content === "string" && spec.content.length > 0) return false;
    if (!BackgroundMediaHydrator.hasRawSource(spec)) return false;
    const nameOrRel =
      BackgroundMediaHydrator.extractRelPath(spec) ||
      spec.uploadName ||
      spec.upload_name ||
      spec.safeName ||
      spec.name ||
      "";
    if (BinaryMediaSpecHydrator.isBinaryMediaPath(nameOrRel)) return false;
    const mime = String(spec.mime_type || spec.mimeType || "").split(";")[0].trim().toLowerCase();
    if (mime && /^(?:audio|video|image)\//.test(mime)) return false;
    if (mime === "application/pdf" || mime === "application/octet-stream") return false;
    return true;
  }

  /** Returns true when relPath is a safe workspace-relative POSIX path without traversal. */
  static isSafeRelPath(relPath) {
    const raw = String(relPath || "").trim();
    if (!raw || raw.includes("\0") || raw.includes("\\")) return false;
    if (raw.startsWith("/") || raw.startsWith("~")) return false;
    const parts = raw.split("/");
    if (_DRIVE_PREFIX_RE.test(parts[0] || "")) return false;
    for (const seg of parts) {
      if (!seg || seg === "." || seg === "..") return false;
    }
    return true;
  }

  /** Extracts a workspace-relative path from spec.rel_path, spec.relPath, or raw_url query params. */
  static extractRelPath(spec) {
    if (!spec || typeof spec !== "object") return "";
    const direct = String(spec.rel_path || spec.relPath || "").trim();
    if (direct) return direct;
    const rawUrl = String(spec.raw_url || spec.rawUrl || "").trim();
    if (!rawUrl) return "";
    try {
      const parsed = new URL(rawUrl, "http://127.0.0.1");
      return String(parsed.searchParams.get("rel_path") || "").trim();
    } catch (_) {
      return "";
    }
  }

  /** Joins a trusted projectsRoot with a validated relPath into an OS-appropriate localPath. */
  static resolveWorkspaceLocalPath(projectsRoot, relPath) {
    const root = String(projectsRoot || "").trim().replace(/[\\/]+$/, "");
    const rel = String(relPath || "").trim();
    if (!root || !BackgroundMediaHydrator.isSafeRelPath(rel)) return "";
    const isWin = root.includes("\\") && !root.includes("/");
    if (isWin) {
      return `${root}\\${rel.replace(/\//g, "\\")}`;
    }
    return `${root}/${rel}`;
  }

  static _isNonSerializableBinary(val) {
    if (!val || typeof val !== "object") return false;
    if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) return true;
    if (typeof Blob === "function" && val instanceof Blob) return true;
    if (typeof File === "function" && val instanceof File) return true;
    return false;
  }

  /** Clones a file spec while omitting File, Blob, Uint8Array, and ArrayBuffer fields for executeScript IPC. */
  static stripNonSerializableFields(spec) {
    if (!spec || typeof spec !== "object") return spec;
    const out = {};
    let measuredBytes = null;
    for (const [key, val] of Object.entries(spec)) {
      if (key === "file" || key === "blob" || key === "arrayBuffer" || key === "buffer" || key === "rawBytes") {
        continue;
      }
      if (key === "bytes" && BackgroundMediaHydrator._isNonSerializableBinary(val)) {
        if (Number.isFinite(val?.byteLength)) measuredBytes = Number(val.byteLength);
        continue;
      }
      if (BackgroundMediaHydrator._isNonSerializableBinary(val)) {
        continue;
      }
      out[key] = val;
    }
    const knownSize = Number(out.size_bytes ?? out.sizeBytes ?? out.bytes ?? measuredBytes);
    if (Number.isFinite(knownSize) && knownSize >= 0) {
      out.size_bytes = knownSize;
      out.bytes = knownSize;
    }
    return out;
  }

  /** Resolves a pooled bridge client from opts.bridgeClient, opts.leaseBridge, or opts.socketPool. */
  static resolveBridge(opts = {}) {
    if (opts?.bridgeClient && typeof opts.bridgeClient.fetchRawFile === "function") {
      return opts.bridgeClient;
    }
    if (opts?.leaseBridge && typeof opts.leaseBridge.fetchRawFile === "function") {
      return opts.leaseBridge;
    }
    const pool = opts?.socketPool || opts?.defaultSocketPool || null;
    if (pool && typeof pool.createPooledBridgeClient === "function") {
      return pool.createPooledBridgeClient({
        baseUrl: opts.bridgeBaseUrl || GemxConfig.BRIDGE.DEFAULT_URL,
        fetchFn: opts.fetchFn || globalThis.fetch,
      });
    }
    return opts?.bridgeClient || opts?.leaseBridge || null;
  }

  /** Fetches and caches workspace projects_root from bridge.getStatus() with a bounded TTL. */
  static async resolveProjectsRoot(bridge, opts = {}) {
    const explicit = String(opts?.projectsRoot || opts?.projects_root || "").trim();
    if (explicit) return explicit;
    if (!bridge || typeof bridge.getStatus !== "function") return "";
    const nowFn = typeof opts?.nowFn === "function" ? opts.nowFn : () => Date.now();
    const ttlMs = Number.isFinite(Number(opts?.statusCacheTtlMs))
      ? Math.max(0, Number(opts.statusCacheTtlMs))
      : BackgroundMediaHydrator.STATUS_CACHE_TTL_MS;
    const cached = _ROOT_CACHE_BY_BRIDGE.get(bridge);
    const now = nowFn();
    if (cached && now - cached.ts <= ttlMs) {
      return cached.projectsRoot;
    }
    try {
      const status = await bridge.getStatus({ timeoutMs: opts?.timeoutMs || 4000 });
      const root = String(status?.projects_root || status?.projectsRoot || "").trim();
      if (root) {
        _ROOT_CACHE_BY_BRIDGE.set(bridge, { projectsRoot: root, ts: now });
      }
      return root;
    } catch (_) {
      return "";
    }
  }

  static _hasNonSerializableOrStreaming(specs) {
    for (const spec of specs) {
      if (!spec || typeof spec !== "object") continue;
      if (BackgroundMediaHydrator.isStrippedTextSpec(spec)) return true;
      if (BinaryMediaSpecHydrator.isStreamingBinarySpec(spec) && BackgroundMediaHydrator.hasRawSource(spec)) {
        return true;
      }
      for (const val of Object.values(spec)) {
        if (BackgroundMediaHydrator._isNonSerializableBinary(val)) return true;
      }
    }
    return false;
  }

  static _resolveSpecLocalPath(spec, projectsRoot) {
    const existing = String(spec?.localPath || spec?.local_path || "").trim();
    if (existing) return existing;
    const relPath = BackgroundMediaHydrator.extractRelPath(spec);
    return BackgroundMediaHydrator.resolveWorkspaceLocalPath(projectsRoot, relPath);
  }

  static _measureBase64ByteLength(b64) {
    const clean = String(b64 || "").replace(/\s+/g, "");
    if (!clean) return 0;
    const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
  }

  static _decodeUtf8RawResult(rawRes = {}) {
    if (rawRes.bytes instanceof Uint8Array) {
      return { text: new TextDecoder("utf-8").decode(rawRes.bytes), byteLen: rawRes.bytes.byteLength };
    }
    if (typeof rawRes.text === "string") {
      return { text: rawRes.text, byteLen: new TextEncoder().encode(rawRes.text).byteLength };
    }
    if (typeof rawRes.content === "string" && rawRes.encoding !== "base64") {
      return { text: rawRes.content, byteLen: new TextEncoder().encode(rawRes.content).byteLength };
    }
    if (typeof rawRes.base64 === "string" && rawRes.base64) {
      const u8 = BinaryMediaSpecHydrator.base64ToBytes(rawRes.base64);
      return { text: new TextDecoder("utf-8").decode(u8), byteLen: u8.byteLength };
    }
    return { text: "", byteLen: 0 };
  }

  static async _hydrateStrippedTextSpec(cleanBase, bridge, opts = {}) {
    const localPath = BackgroundMediaHydrator._resolveSpecLocalPath(cleanBase, opts?.projectsRoot || "");
    const uploadName = String(
      cleanBase.uploadName || cleanBase.upload_name || cleanBase.safeName || cleanBase.name || "pack.txt"
    ).trim();
    if (!bridge || typeof bridge.fetchRawFile !== "function") {
      throw new Error("Bridge fetchRawFile unavailable for Service-Worker text-pack hydration.");
    }
    const rawRoute =
      cleanBase.raw_url ||
      cleanBase.rawUrl ||
      BinaryMediaSpecHydrator.normalizeRawFileRoute(cleanBase.rel_path || cleanBase.relPath || uploadName);
    const rawRes = await bridge.fetchRawFile(rawRoute, { timeoutMs: opts?.timeoutMs, includeBase64: true });
    if (!rawRes || !rawRes.ok) {
      throw new Error(rawRes?.error || `Failed to fetch text pack in Service Worker (${rawRoute}).`);
    }
    const { text, byteLen } = BackgroundMediaHydrator._decodeUtf8RawResult(rawRes);
    const mime = String(cleanBase.mime_type || cleanBase.mimeType || rawRes.mimeType || "text/plain")
      .split(";")[0]
      .trim() || "text/plain";
    const out = {
      ...cleanBase,
      name: cleanBase.name || uploadName,
      uploadName,
      safeName: cleanBase.safeName || uploadName,
      mime_type: mime,
      mimeType: mime,
      encoding: "utf-8",
      content: text,
      size_bytes: byteLen,
      bytes: byteLen,
      is_binary: false,
      ...(localPath ? { localPath } : {}),
    };
    delete out.base64;
    return out;
  }

  /** Hydrates one streaming binary or stripped text spec in the Service Worker into a stage spec. */
  static async hydrateSingleSpec(spec, bridge, opts = {}) {
    if (!spec || typeof spec !== "object") return spec;
    const cleanBase = BackgroundMediaHydrator.stripNonSerializableFields(spec);
    if (BackgroundMediaHydrator.isStrippedTextSpec(spec)) {
      return await BackgroundMediaHydrator._hydrateStrippedTextSpec(cleanBase, bridge, opts);
    }
    if (!BinaryMediaSpecHydrator.isStreamingBinarySpec(spec) || !BackgroundMediaHydrator.hasRawSource(spec)) {
      return cleanBase;
    }
    const maxInline = Number.isFinite(Number(opts?.maxInlineBytes))
      ? Math.max(0, Number(opts.maxInlineBytes))
      : BackgroundMediaHydrator.MAX_INLINE_BASE64_BYTES;
    const localPath = BackgroundMediaHydrator._resolveSpecLocalPath(cleanBase, opts?.projectsRoot || "");
    const uploadName = String(
      cleanBase.uploadName || cleanBase.upload_name || cleanBase.safeName || cleanBase.name || "media.bin"
    ).trim();
    const hasInlineB64 = cleanBase.encoding === "base64" && typeof cleanBase.content === "string" && cleanBase.content.length > 0;
    if (hasInlineB64) {
      const b64Bytes = BackgroundMediaHydrator._measureBase64ByteLength(cleanBase.content);
      const mime = BinaryMediaSpecHydrator.inferMediaMimeType(uploadName, cleanBase.mime_type || cleanBase.mimeType || "");
      const out = { ...cleanBase, name: cleanBase.name || uploadName, uploadName, safeName: cleanBase.safeName || uploadName, mime_type: mime, mimeType: mime, is_binary: true };
      delete out.base64;
      if (localPath) out.localPath = localPath;
      if (b64Bytes > maxInline) {
        if (!localPath) throw new Error(`Binary media ${uploadName} exceeds inline base64 cap (${maxInline}B) without a workspace localPath.`);
        delete out.encoding;
        delete out.content;
      }
      return out;
    }
    const declaredSize = Number(cleanBase.size_bytes ?? cleanBase.sizeBytes ?? cleanBase.bytes ?? 0);
    if (Number.isFinite(declaredSize) && declaredSize > maxInline) {
      if (!localPath) {
        throw new Error(`Binary media ${uploadName} (${declaredSize}B) exceeds 36 MiB inline limit and has no safe workspace localPath.`);
      }
      const mime = BinaryMediaSpecHydrator.inferMediaMimeType(uploadName, cleanBase.mime_type || cleanBase.mimeType || "");
      const out = { ...cleanBase, name: cleanBase.name || uploadName, uploadName, safeName: cleanBase.safeName || uploadName, mime_type: mime, mimeType: mime, size_bytes: declaredSize, bytes: declaredSize, is_binary: true, localPath };
      delete out.encoding;
      delete out.content;
      delete out.base64;
      return out;
    }
    if (!bridge || typeof bridge.fetchRawFile !== "function") {
      throw new Error("Bridge fetchRawFile unavailable for Service-Worker binary media hydration.");
    }
    const targetRoute = cleanBase.raw_url || cleanBase.rawUrl || cleanBase.rel_path || cleanBase.relPath || uploadName;
    const rawRes = await bridge.fetchRawFile(targetRoute, { timeoutMs: opts?.timeoutMs, includeBase64: true });
    if (!rawRes || !rawRes.ok) {
      throw new Error(rawRes?.error || `Failed to fetch binary media in Service Worker (${targetRoute}).`);
    }
    const u8 = rawRes.bytes instanceof Uint8Array ? rawRes.bytes : null;
    const rawB64 = typeof rawRes.base64 === "string" && rawRes.base64 ? rawRes.base64 : "";
    const byteLen = u8 ? u8.byteLength : Number(rawRes.sizeBytes ?? rawRes.size_bytes ?? BackgroundMediaHydrator._measureBase64ByteLength(rawB64));
    const mime = BinaryMediaSpecHydrator.inferMediaMimeType(uploadName, cleanBase.mime_type || cleanBase.mimeType || rawRes.mimeType || "");
    const dur = cleanBase.duration_sec ?? cleanBase.durationSec ?? rawRes.duration_sec ?? rawRes.durationSec ?? null;
    const out = {
      ...cleanBase,
      name: cleanBase.name || uploadName,
      uploadName,
      safeName: cleanBase.safeName || uploadName,
      mime_type: mime,
      mimeType: mime,
      size_bytes: byteLen,
      bytes: byteLen,
      is_binary: true,
      ...(dur !== null && Number.isFinite(Number(dur)) ? { duration_sec: Number(dur), durationSec: Number(dur) } : {}),
      ...(localPath ? { localPath } : {}),
    };
    delete out.base64;
    if (byteLen <= maxInline) {
      out.encoding = "base64";
      out.content = rawB64 || (u8 ? BinaryMediaSpecHydrator.bytesToBase64(u8) : "");
    } else {
      delete out.encoding;
      delete out.content;
      if (!localPath) {
        throw new Error(`Binary media ${uploadName} (${byteLen}B) exceeds 36 MiB inline limit and has no safe workspace localPath.`);
      }
    }
    return out;
  }

  static _buildSlimSpecs(stageSpecs = []) {
    const sanitized = BinaryMediaSpecHydrator.sanitizeSpecsForIpc(stageSpecs);
    return sanitized.map((slim, idx) => {
      const src = stageSpecs[idx];
      if (!slim || typeof slim !== "object" || !src || typeof src !== "object") return slim;
      const isBin = Boolean(
        src.is_binary || src.encoding === "base64" || BinaryMediaSpecHydrator.isStreamingBinarySpec(src)
      );
      const hasRel = Boolean(BackgroundMediaHydrator.extractRelPath(src));
      if (isBin || hasRel) {
        const out = { ...slim };
        delete out.content;
        delete out.base64;
        if (out.encoding === "base64") delete out.encoding;
        return out;
      }
      if (typeof src.content === "string" && !("content" in slim)) {
        return { ...slim, content: src.content };
      }
      return slim;
    });
  }

  /** Hydrates binary and stripped text specs for staging and returns slimSpecs for tab state seeding. */
  static async prepareStageSpecs(fileSpecs = [], opts = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs : [];
    if (specs.length === 0 || !BackgroundMediaHydrator._hasNonSerializableOrStreaming(specs)) {
      return {
        stageSpecs: specs,
        slimSpecs: BackgroundMediaHydrator._buildSlimSpecs(specs),
        hydratedCount: 0,
        projectsRoot: "",
      };
    }
    const bridge = BackgroundMediaHydrator.resolveBridge(opts);
    const projectsRoot = await BackgroundMediaHydrator.resolveProjectsRoot(bridge, opts);
    const stageSpecs = [];
    let hydratedCount = 0;
    for (const spec of specs) {
      const needsHydrate =
        BackgroundMediaHydrator.isStrippedTextSpec(spec) ||
        (BinaryMediaSpecHydrator.isStreamingBinarySpec(spec) && BackgroundMediaHydrator.hasRawSource(spec));
      const next = await BackgroundMediaHydrator.hydrateSingleSpec(spec, bridge, { ...opts, projectsRoot });
      if (needsHydrate) hydratedCount += 1;
      stageSpecs.push(next);
    }
    const slimSpecs = BackgroundMediaHydrator._buildSlimSpecs(stageSpecs);
    return { stageSpecs, slimSpecs, hydratedCount, projectsRoot };
  }

  /** Re-hydrates fetchUrl and stripped disk-backed text specs into UTF-8 text for aborted-turn retries. */
  static async hydrateRetryTextSpecs(fileSpecs = [], opts = {}) {
    const specs = Array.isArray(fileSpecs) ? fileSpecs : [];
    const fetchFn = typeof opts?.fetchFn === "function" ? opts.fetchFn : null;
    const bridge = opts?.bridge || opts?.bridgeClient || null;
    const baseUrl = String(opts?.bridgeBaseUrl || GemxConfig.BRIDGE.DEFAULT_URL || "http://127.0.0.1:8766").replace(/\/+$/, "");
    const out = [];
    for (const sp of specs) {
      if (!sp || typeof sp !== "object") {
        out.push(sp);
        continue;
      }
      if (!sp.content && sp.fetchUrl && fetchFn) {
        const resp = await fetchFn(sp.fetchUrl);
        out.push({ ...sp, content: typeof resp?.text === "function" ? await resp.text() : "" });
        continue;
      }
      if (!BackgroundMediaHydrator.isStrippedTextSpec(sp)) {
        out.push(sp);
        continue;
      }
      if (bridge && typeof bridge.fetchRawFile === "function") {
        out.push(await BackgroundMediaHydrator.hydrateSingleSpec(sp, bridge, opts));
        continue;
      }
      if (fetchFn && opts?.allowFetchFallback !== false) {
        try {
          const route =
            sp.raw_url ||
            sp.rawUrl ||
            BinaryMediaSpecHydrator.normalizeRawFileRoute(sp.rel_path || sp.relPath || "");
          const url = /^https?:\/\//i.test(route) ? route : baseUrl + (route.startsWith("/") ? route : "/" + route);
          const resp = await fetchFn(url);
          if (resp && resp.ok !== false) {
            const txt =
              typeof resp.text === "function"
                ? await resp.text()
                : typeof resp.arrayBuffer === "function"
                ? new TextDecoder("utf-8").decode(new Uint8Array(await resp.arrayBuffer()))
                : "";
            if (txt.length > 0) {
              const byteLen = new TextEncoder().encode(txt).byteLength;
              out.push({ ...sp, encoding: "utf-8", content: txt, size_bytes: byteLen, bytes: byteLen, is_binary: false });
              continue;
            }
          }
        } catch (_) {}
      }
      out.push(sp);
    }
    return out;
  }
}
