/**
 * Normalizes outgoing GemX attachment fileSpecs so UTF-8 source, config, shell,
 * Lisp, Org, log, and extensionless files inject as text/plain while preserving
 * exact filenames and true binary MIME types.
 */

const TEXT_PLAIN_MIME = "text/plain";
const OCTET_STREAM_MIME = "application/octet-stream";

const BINARY_MIME_MAP = Object.freeze({
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".tar": "application/x-tar",
  ".7z": "application/x-7z-compressed",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
});

const TEXT_EXT_RE =
  /\.(?:el|sh|bash|zsh|org|meta|log|jsonl|toml|ya?ml|sql|proto|mk|conf|ini|py|js|mjs|cjs|ts|tsx|jsx|dart|md|markdown|txt|text|json|dot|csv|xml|html|css|ics|gitignore)$/i;

const TEXT_NAME_RE =
  /^(?:makefile|\.makefile\.inherit|dockerfile|\.gitignore|license|readme)$/i;

const TEXT_LIKE_APP_MIME_RE =
  /^application\/(?:json|javascript|ecmascript|xml|x-sh|x-shellscript|x-yaml|toml|x-elisp)$/i;

function _extractLeaf(pathOrName = "") {
  const clean = String(pathOrName || "").replace(/\\/g, "/").trim();
  if (!clean) return "";
  const parts = clean.split("/");
  return parts[parts.length - 1].trim();
}

function _extractExt(leaf = "") {
  const low = String(leaf || "").toLowerCase();
  const dot = low.lastIndexOf(".");
  return dot > 0 ? low.slice(dot) : "";
}

/** Normalizes outgoing GemX fileSpecs to text/plain or canonical binary MIMEs. */
export class AttachmentMimeNormalizer {
  static TEXT_PLAIN_MIME = TEXT_PLAIN_MIME;
  static BINARY_MIME_MAP = BINARY_MIME_MAP;

  /** Return canonical binary MIME type for a binary path, or null. */
  static binaryMimeForPath(pathOrName = "") {
    const ext = _extractExt(_extractLeaf(pathOrName));
    return ext && Object.prototype.hasOwnProperty.call(BINARY_MIME_MAP, ext)
      ? BINARY_MIME_MAP[ext]
      : null;
  }

  /** Return true when pathOrName ends with a known binary extension. */
  static isBinaryPath(pathOrName = "") {
    return AttachmentMimeNormalizer.binaryMimeForPath(pathOrName) !== null;
  }

  /** Return true when pathOrName matches a UTF-8 text extension or filename. */
  static isTextPath(pathOrName = "") {
    const leaf = _extractLeaf(pathOrName);
    if (!leaf) return false;
    if (AttachmentMimeNormalizer.isBinaryPath(leaf)) return false;
    return TEXT_EXT_RE.test(leaf) || TEXT_NAME_RE.test(leaf);
  }

  /** Return true when spec represents a binary attachment payload. */
  static isBinarySpec(spec = null) {
    if (typeof spec === "string") {
      return AttachmentMimeNormalizer.isBinaryPath(spec);
    }
    if (!spec || typeof spec !== "object") return false;
    const name =
      spec.safeName || spec.uploadName || spec.upload_name || spec.name || spec.rel_path || "";
    if (AttachmentMimeNormalizer.isBinaryPath(name)) return true;
    return Boolean(
      spec.is_binary ||
        spec.isBinary ||
        spec.raw_url ||
        spec.rawUrl ||
        spec.encoding === "base64" ||
        spec.isBase64 ||
        spec.bytes instanceof Uint8Array ||
        spec.content instanceof Uint8Array ||
        spec.blob ||
        spec.file
    );
  }

  /** Normalize MIME to text/plain for UTF-8 text and canonical binary MIMEs. */
  static normalizeMimeType(pathOrName = "", explicitMime = "", isBinary = false) {
    const leaf = _extractLeaf(pathOrName);
    const binMime = AttachmentMimeNormalizer.binaryMimeForPath(leaf);
    if (binMime) return binMime;
    if (AttachmentMimeNormalizer.isTextPath(leaf)) return TEXT_PLAIN_MIME;

    const cleanExp = String(explicitMime || "").split(";")[0].trim().toLowerCase();
    if (!isBinary) {
      const ext = _extractExt(leaf);
      const isSingleDotfile = leaf.startsWith(".") && leaf.indexOf(".", 1) < 0;
      if (
        !ext ||
        isSingleDotfile ||
        !cleanExp ||
        cleanExp === OCTET_STREAM_MIME ||
        cleanExp.startsWith("text/") ||
        TEXT_LIKE_APP_MIME_RE.test(cleanExp)
      ) {
        return TEXT_PLAIN_MIME;
      }
      return cleanExp;
    }
    return cleanExp || OCTET_STREAM_MIME;
  }

  /** Return a normalized copy of one fileSpec with text/plain or binary MIME. */
  static normalizeSpec(spec = null) {
    if (!spec || typeof spec !== "object") return spec;
    const name =
      spec.safeName || spec.uploadName || spec.upload_name || spec.name || spec.rel_path || "";
    const isBin = AttachmentMimeNormalizer.isBinarySpec(spec);
    const rawMime = spec.mimeType || spec.mime_type || spec.file?.type || spec.blob?.type || "";
    const normMime = AttachmentMimeNormalizer.normalizeMimeType(name, rawMime, isBin);
    if (spec.mimeType === normMime && spec.mime_type === normMime) return spec;
    return { ...spec, mimeType: normMime, mime_type: normMime };
  }

  /** Normalize an array of outgoing fileSpecs while preserving filenames. */
  static normalizeFileSpecs(fileSpecs = []) {
    if (!Array.isArray(fileSpecs)) return [];
    return fileSpecs.map((spec) => AttachmentMimeNormalizer.normalizeSpec(spec));
  }
}
