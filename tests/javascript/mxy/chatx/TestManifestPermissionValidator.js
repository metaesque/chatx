import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ManifestPermissionValidator } from "../../../../lib/javascript/mxy/chatx/ManifestPermissionValidator.js";
import { findJsDocViolationsInSource, validateManifest } from "../../../../bin/check_chatx.js";

const GEMX_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

test("test_findDisallowedOptionalPermissions", () => {
  assert.deepEqual(
    ManifestPermissionValidator.findDisallowedOptionalPermissions({
      optional_permissions: ["debugger", "clipboardRead", "tabs"],
    }),
    ["debugger", "tabs"]
  );
  assert.deepEqual(
    ManifestPermissionValidator.findDisallowedOptionalPermissions({
      optional_permissions: ["clipboardRead"],
    }),
    []
  );
  assert.deepEqual(ManifestPermissionValidator.findDisallowedOptionalPermissions({}), []);
});

test("test_findDisallowedHostPermissions", () => {
  assert.deepEqual(
    ManifestPermissionValidator.findDisallowedHostPermissions({
      host_permissions: ["https://gemini.google.com/*", "https://*/*", "<all_urls>"],
    }),
    ["https://*/*", "<all_urls>"]
  );
  assert.deepEqual(
    ManifestPermissionValidator.findDisallowedHostPermissions({
      host_permissions: ["https://gemini.google.com/*", "http://127.0.0.1:8766/*"],
    }),
    []
  );
});

test("test_findInvalidOptionalHostPermissions", () => {
  assert.deepEqual(
    ManifestPermissionValidator.findInvalidOptionalHostPermissions({
      optional_host_permissions: ["https://*/*", "http://*/*"],
    }),
    []
  );
  assert.deepEqual(
    ManifestPermissionValidator.findInvalidOptionalHostPermissions({
      optional_host_permissions: ["https://*/*", "file:///*", "chrome://*/*"],
    }),
    ["file:///*", "chrome://*/*"]
  );
  assert.deepEqual(
    ManifestPermissionValidator.findInvalidOptionalHostPermissions({
      optional_host_permissions: "https://*/*",
    }),
    ["<non-array>"]
  );
});

test("test_validateManifest_live", () => {
  const manifest = validateManifest(GEMX_ROOT);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes("debugger"), true);
  assert.equal(manifest.permissions.includes("activeTab"), true);
  assert.equal(manifest.permissions.includes("contextMenus"), true);
  assert.deepEqual(manifest.host_permissions, [
    "https://gemini.google.com/*",
    "http://127.0.0.1:8766/*",
  ]);
  assert.deepEqual(manifest.optional_host_permissions, ["https://*/*", "http://*/*"]);
  assert.equal(typeof manifest.action?.default_title, "string");
  assert.deepEqual(
    ManifestPermissionValidator.findDisallowedOptionalPermissions(manifest),
    []
  );
});

test("test_validateManifest_rejects", () => {
  const base = {
    manifest_version: 3,
    background: { service_worker: "ext/background.js" },
    permissions: ["alarms", "debugger", "activeTab", "contextMenus"],
    host_permissions: ["https://gemini.google.com/*", "http://127.0.0.1:8766/*"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    action: { default_title: "ChelaX Form Capture" },
  };
  assert.equal(ManifestPermissionValidator.validateManifest(base), base);

  assert.throws(
    () => ManifestPermissionValidator.validateManifest({ ...base, manifest_version: 2 }),
    /manifest_version: 3/
  );
  assert.throws(
    () => ManifestPermissionValidator.validateManifest({ ...base, background: {} }),
    /background\.service_worker/
  );
  assert.throws(
    () => ManifestPermissionValidator.validateManifest({ ...base, permissions: ["alarms"] }),
    /required permission: debugger/
  );
  assert.throws(
    () =>
      ManifestPermissionValidator.validateManifest({
        ...base,
        optional_permissions: ["debugger"],
      }),
    /disallowed MV3 optional_permissions: debugger/
  );
  assert.throws(
    () =>
      ManifestPermissionValidator.validateManifest({
        ...base,
        host_permissions: ["https://*/*"],
      }),
    /broad required host_permissions/
  );
  assert.throws(
    () =>
      ManifestPermissionValidator.validateManifest({
        ...base,
        optional_host_permissions: ["file:///*"],
      }),
    /invalid optional_host_permissions/
  );
  assert.throws(
    () =>
      ManifestPermissionValidator.validateManifest({
        ...base,
        action: { default_title: 42 },
      }),
    /action\.default_title/
  );
});

test("test_validateManifest_jsdoc", () => {
  const src = fs.readFileSync(
    path.join(GEMX_ROOT, "lib/javascript/mxy/chatx/ManifestPermissionValidator.js"),
    "utf8"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(src, "ManifestPermissionValidator.js"),
    []
  );
});
