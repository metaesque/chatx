/** Validates MV3 manifest permissions, action, and least-privilege host patterns. */
export class ManifestPermissionValidator {
  static DISALLOWED_MV3_OPTIONAL_PERMISSIONS = Object.freeze([
    "debugger",
    "tabs",
    "nativeMessaging",
    "proxy",
    "unlimitedStorage",
  ]);
  static REQUIRED_PERMISSIONS = Object.freeze(["debugger"]);
  static DISALLOWED_BROAD_HOST_PATTERNS = Object.freeze([
    "<all_urls>",
    "*://*/*",
    "http://*/*",
    "https://*/*",
  ]);
  static SAFE_OPTIONAL_HOST_RE = /^https?:\/\/[^/\s]+\/.*$/;

  /** Returns any MV3-disallowed permission strings declared in manifest.optional_permissions. */
  static findDisallowedOptionalPermissions(manifest) {
    const opt = Array.isArray(manifest?.optional_permissions)
      ? manifest.optional_permissions
      : [];
    const banned = new Set(ManifestPermissionValidator.DISALLOWED_MV3_OPTIONAL_PERMISSIONS);
    return opt
      .map((entry) => String(entry || "").trim())
      .filter((entry) => entry && banned.has(entry));
  }

  /** Returns overly broad host patterns declared in required manifest.host_permissions. */
  static findDisallowedHostPermissions(manifest) {
    const hosts = Array.isArray(manifest?.host_permissions)
      ? manifest.host_permissions
      : [];
    const banned = new Set(ManifestPermissionValidator.DISALLOWED_BROAD_HOST_PATTERNS);
    return hosts
      .map((entry) => String(entry || "").trim())
      .filter((entry) => entry && banned.has(entry));
  }

  /** Returns invalid or non-HTTP(S) entries declared in manifest.optional_host_permissions. */
  static findInvalidOptionalHostPermissions(manifest) {
    if (manifest?.optional_host_permissions === undefined) return [];
    if (!Array.isArray(manifest.optional_host_permissions)) {
      return ["<non-array>"];
    }
    return manifest.optional_host_permissions
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter((entry) => !ManifestPermissionValidator.SAFE_OPTIONAL_HOST_RE.test(entry));
  }

  /** Validates MV3 manifest version, service worker, permissions, action, and host scope. */
  static validateManifest(manifest) {
    if (!manifest || typeof manifest !== "object") {
      throw new Error("manifest.json must contain a JSON object.");
    }
    if (manifest.manifest_version !== 3) {
      throw new Error("manifest.json must declare manifest_version: 3.");
    }
    if (!manifest.background || !manifest.background.service_worker) {
      throw new Error("manifest.json missing background.service_worker.");
    }
    const perms = Array.isArray(manifest.permissions)
      ? manifest.permissions.map((entry) => String(entry || "").trim())
      : [];
    for (const req of ManifestPermissionValidator.REQUIRED_PERMISSIONS) {
      if (!perms.includes(req)) {
        throw new Error(`manifest.json must declare required permission: ${req}.`);
      }
    }
    const disallowed = ManifestPermissionValidator.findDisallowedOptionalPermissions(manifest);
    if (disallowed.length > 0) {
      throw new Error(
        `manifest.json declares disallowed MV3 optional_permissions: ${disallowed.join(", ")}.`
      );
    }
    const broadHosts = ManifestPermissionValidator.findDisallowedHostPermissions(manifest);
    if (broadHosts.length > 0) {
      throw new Error(
        `manifest.json declares broad required host_permissions: ${broadHosts.join(", ")}.`
      );
    }
    const badOptHosts = ManifestPermissionValidator.findInvalidOptionalHostPermissions(manifest);
    if (badOptHosts.length > 0) {
      throw new Error(
        `manifest.json declares invalid optional_host_permissions: ${badOptHosts.join(", ")}.`
      );
    }
    if (manifest.action !== undefined) {
      if (!manifest.action || typeof manifest.action !== "object" || Array.isArray(manifest.action)) {
        throw new Error("manifest.json action must be a JSON object.");
      }
      if (
        manifest.action.default_title !== undefined &&
        typeof manifest.action.default_title !== "string"
      ) {
        throw new Error("manifest.json action.default_title must be a string.");
      }
    }
    return manifest;
  }
}
