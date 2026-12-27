import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { AttachmentMimeNormalizer } from "../../../../lib/javascript/mxy/chatx/AttachmentMimeNormalizer.js";
import { ServiceWorkerImportVerifier } from "../../../../lib/javascript/mxy/chatx/ServiceWorkerImportVerifier.js";

test("test_binaryMimeForPath", () => {
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("dir/spec.PDF"), "application/pdf");
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("img.png"), "image/png");
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("photo.jpg"), "image/jpeg");
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("arch.zip"), "application/zip");
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("dump.gz"), "application/gzip");
  assert.equal(AttachmentMimeNormalizer.binaryMimeForPath("metaqs.el"), null);
});

test("test_isBinaryPath", () => {
  assert.equal(AttachmentMimeNormalizer.isBinaryPath("doc.pdf"), true);
  assert.equal(AttachmentMimeNormalizer.isBinaryPath("clip.m4a"), true);
  assert.equal(AttachmentMimeNormalizer.isBinaryPath("metaqs.sh"), false);
  assert.equal(AttachmentMimeNormalizer.isBinaryPath("Makefile"), false);
});

test("test_isTextPath", () => {
  assert.equal(AttachmentMimeNormalizer.isTextPath("lisp/metaqs.el"), true);
  assert.equal(AttachmentMimeNormalizer.isTextPath("bin/metaqs.sh"), true);
  assert.equal(AttachmentMimeNormalizer.isTextPath("Makefile"), true);
  assert.equal(AttachmentMimeNormalizer.isTextPath(".gitignore"), true);
  assert.equal(AttachmentMimeNormalizer.isTextPath("diagram.png"), false);
});

test("test_isBinarySpec", () => {
  assert.equal(AttachmentMimeNormalizer.isBinarySpec({ name: "doc.pdf" }), true);
  assert.equal(AttachmentMimeNormalizer.isBinarySpec({ name: "raw", encoding: "base64" }), true);
  assert.equal(AttachmentMimeNormalizer.isBinarySpec({ name: "a.m4a", raw_url: "/raw-file?rel_path=a.m4a" }), true);
  assert.equal(AttachmentMimeNormalizer.isBinarySpec({ name: "metaqs.el", content: "(ok)\n" }), false);
});

test("test_normalizeMimeType_code", () => {
  const names = [
    "metaqs.el", "metaqs.sh", "env.bash", "rc.zsh", "notes.org", "entry.meta",
    "daemon.log", "events.jsonl", "pyproject.toml", "config.yaml", "ci.yml",
    "schema.sql", "rpc.proto", "rules.mk", "nginx.conf", "app.ini",
    "Makefile", ".gitignore", "README_LOCAL", "mod.py", "notes.txt",
  ];
  for (const nm of names) {
    assert.equal(
      AttachmentMimeNormalizer.normalizeMimeType(nm, "application/octet-stream", false),
      "text/plain",
      nm
    );
  }
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("metaqs.sh", "application/x-sh", false), "text/plain");
});

test("test_normalizeMimeType_binary", () => {
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("spec.pdf", "", true), "application/pdf");
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("img.png", "", true), "image/png");
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("photo.jpg", "", true), "image/jpeg");
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("bundle.zip", "", true), "application/zip");
  assert.equal(AttachmentMimeNormalizer.normalizeMimeType("archive.gz", "", true), "application/gzip");
});

test("test_normalizeSpec", () => {
  const elSpec = AttachmentMimeNormalizer.normalizeSpec({
    name: "metaqs.el",
    safeName: "metaqs.el",
    content: "(provide 'metaqs)\n",
    mimeType: "application/x-elisp",
  });
  assert.equal(elSpec.name, "metaqs.el");
  assert.equal(elSpec.safeName, "metaqs.el");
  assert.equal(elSpec.mimeType, "text/plain");
  assert.equal(elSpec.mime_type, "text/plain");

  const already = { name: "a.txt", mimeType: "text/plain", mime_type: "text/plain" };
  assert.equal(AttachmentMimeNormalizer.normalizeSpec(already), already);
});

test("test_normalizeFileSpecs", () => {
  const out = AttachmentMimeNormalizer.normalizeFileSpecs([
    { name: "metaqs.sh", content: "#!/bin/sh\necho ok\n", mimeType: "application/x-sh" },
    { name: "EXTENSIONLESS", content: "plain utf-8\n" },
    { name: "report.pdf", is_binary: true, raw_url: "/raw-file?rel_path=report.pdf" },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].name, "metaqs.sh");
  assert.equal(out[0].mimeType, "text/plain");
  assert.equal(out[1].name, "EXTENSIONLESS");
  assert.equal(out[1].mimeType, "text/plain");
  assert.equal(out[2].mimeType, "application/pdf");
});

test("test_flow_jsdocAndSwImports", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const modPath = path.resolve(
    here,
    "../../../../lib/javascript/mxy/chatx/AttachmentMimeNormalizer.js"
  );
  const src = fs.readFileSync(modPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(src, "AttachmentMimeNormalizer.js"), []);
  const probe = ServiceWorkerImportVerifier.inspectSourceImports("import('./x.js');", "p.js");
  const violKey = Object.keys(probe).find((k) => Array.isArray(probe[k]) && probe[k].length === 1);
  assert.deepEqual(
    ServiceWorkerImportVerifier.inspectSourceImports(src, "AttachmentMimeNormalizer.js")[violKey],
    []
  );
});
