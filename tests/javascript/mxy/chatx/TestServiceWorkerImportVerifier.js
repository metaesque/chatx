import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkServiceWorkerImports } from "../../../../bin/check_chatx.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

const TEST_FILE = fileURLToPath(import.meta.url);
const GEMX_ROOT = path.resolve(path.dirname(TEST_FILE), "../../../..");

test("test_tokenizeModuleSource_literalsAndMeta", () => {
  const src = [
    "// import('./ignored_comment.js')",
    "/* await import('./ignored_block.js') */",
    "const s = \"await import('./ignored_str.js')\";",
    "const r = /import\\s*\\(/i;",
    "const u = import.meta.url;",
    "const obj = { async import() { return 1; }, call: () => u.import('./ok') };",
  ].join("\n");
  const parsed = ServiceWorkerImportVerifier.inspectSourceImports(src, "ext/sw.js");
  assert.equal(parsed.dynamicViolations.length, 0);
  assert.deepEqual(parsed.staticSpecifiers, []);
});

test("test_inspectSourceImports_staticAndDynamic", () => {
  const src = [
    'import { A } from "./a.js";',
    'import "./side.js";',
    'export { B } from "../lib/b.js";',
    "async function bad() {",
    '  const mod = await import("./lazy.js");',
    "  const tpl = `${await import('./nested_tpl.js')}`;",
    "  return [A, mod, tpl];",
    "}",
  ].join("\n");
  const parsed = ServiceWorkerImportVerifier.inspectSourceImports(src, "ext/background.js");
  assert.deepEqual(
    parsed.staticSpecifiers.map((s) => s.specifier),
    ["./a.js", "./side.js", "../lib/b.js"]
  );
  assert.equal(parsed.dynamicViolations.length, 2);
  assert.equal(parsed.dynamicViolations[0].line, 5);
  assert.equal(parsed.dynamicViolations[1].line, 6);
});

test("test_verifyServiceWorkerGraph_rejectsDyn", () => {
  const root = "/virtual/chatx";
  const files = new Map([
    [
      "/virtual/chatx/manifest.json",
      JSON.stringify({ manifest_version: 3, background: { service_worker: "ext/background.js" } }),
    ],
    [
      "/virtual/chatx/ext/background.js",
      'import { KeepAwake } from "../lib/KeepAwake.js";\nexport const ok = KeepAwake;\n',
    ],
    [
      "/virtual/chatx/lib/KeepAwake.js",
      [
        'import { Cycle } from "../ext/background.js";',
        "export class KeepAwake {",
        "  static async load() {",
        '    return await import("./Uploader.js");',
        "  }",
        "}",
      ].join("\n"),
    ],
  ]);

  assert.throws(
    () =>
      ServiceWorkerImportVerifier.verifyServiceWorkerGraph(root, {
        existsFn: (p) => files.has(path.resolve(p)),
        readTextFn: (p) => files.get(path.resolve(p)) || "",
      }),
    /lib\/KeepAwake\.js:4 \[DYNAMIC_IMPORT\]/
  );
});

test("test_verifyServiceWorkerGraph_missingMod", () => {
  const root = "/virtual/chatx";
  const files = new Map([
    [
      "/virtual/chatx/manifest.json",
      JSON.stringify({ manifest_version: 3, background: { service_worker: "ext/background.js" } }),
    ],
    [
      "/virtual/chatx/ext/background.js",
      'import { Missing } from "../lib/Missing.js";\nimport pkg from "bare-pkg";\n',
    ],
  ]);

  const res = ServiceWorkerImportVerifier.verifyServiceWorkerGraph(root, {
    existsFn: (p) => files.has(path.resolve(p)),
    readTextFn: (p) => files.get(path.resolve(p)) || "",
    throwOnViolation: false,
  });
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.violations.map((v) => v.kind).sort(),
    ["MISSING_MODULE", "UNSUPPORTED_SPECIFIER"]
  );
});

test("test_verifyServiceWorkerGraph_liveGemxSw", () => {
  const res = ServiceWorkerImportVerifier.verifyServiceWorkerGraph(GEMX_ROOT);
  assert.equal(res.ok, true);
  assert.equal(res.violations.length, 0);
  assert.ok(res.visitedFiles.includes("ext/background.js"));
  assert.ok(
    res.visitedFiles.includes("lib/javascript/mxy/core/chromex/CdpTabKeepAwake.js")
  );
  assert.ok(
    res.visitedFiles.includes("lib/javascript/mxy/core/chromex/GeminiComposerUploader.js")
  );
});

test("test_checkServiceWorkerImports_standaloneTmp", () => {
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gemx_sw_chk_")));
  try {
    fs.mkdirSync(path.join(tmpRoot, "ext"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, "manifest.json"),
      JSON.stringify({ manifest_version: 3, background: { service_worker: "ext/background.js" } })
    );
    fs.writeFileSync(path.join(tmpRoot, "ext", "background.js"), "export const BG = 1;\n");
    const okRes = checkServiceWorkerImports(tmpRoot);
    assert.equal(okRes.ok, true);
    assert.deepEqual(okRes.visitedFiles, ["ext/background.js"]);

    fs.writeFileSync(
      path.join(tmpRoot, "ext", "background.js"),
      'export async function bad() { return await import("./dyn.js"); }\n'
    );
    assert.throws(() => checkServiceWorkerImports(tmpRoot), /DYNAMIC_IMPORT/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
