import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { MarkdownTurnSanitizer } from "../../../../lib/javascript/mxy/chatx/MarkdownTurnSanitizer.js";

test("test_stripAttachmentChipNodes_dom", () => {
  let removed = 0;
  const chip = {
    nodeType: 1,
    tagName: "FILE-PREVIEW-CHIP",
    className: "file-preview-chip",
    getAttribute: () => "uploaded-file-chip",
    remove() {
      removed += 1;
    },
  };
  assert.equal(MarkdownTurnSanitizer.isAttachmentChipElement(chip), true);
  assert.equal(MarkdownTurnSanitizer.isAttachmentChipElement({ nodeType: 1, tagName: "P", className: "" }), false);

  const rootClone = {
    querySelectorAll: () => [chip],
  };
  assert.equal(MarkdownTurnSanitizer.stripAttachmentChipNodes(rootClone), 1);
  assert.equal(removed, 1);
});

test("test_stripAttachmentChipLines_prose", () => {
  const raw = [
    "auto_arch_seed.txt",
    "read_t1_9b35af.txt (98.7 KB)",
    "Keep the actual prose discussing auto_arch_seed.txt here.",
    "```text",
    "auto_arch_seed.txt",
    "```",
  ].join("\n");
  const cleaned = MarkdownTurnSanitizer.stripAttachmentChipLines(raw, [
    "auto_arch_seed.txt",
    { filename: "read_t1_9b35af.txt" },
  ]);
  assert.equal(cleaned.startsWith("Keep the actual prose"), true);
  assert.ok(cleaned.includes("```text\nauto_arch_seed.txt\n```"), "Must preserve fenced code content");
});

test("test_restoreDunderIdentifiers_python", () => {
  const sample = [
    "Preserve Python dunders (**init**, **all**, **getattr**) and **slots**.",
    "Update def **init**(self) and if **name** == '**main**': Path(**file**).",
    "if **name** == '**main**': Path(**file**).",
    "Keep **all** tests green and **next** batch concise.",
  ].join("\n");
  const restored = MarkdownTurnSanitizer.restoreDunderIdentifiers(sample);
  assert.ok(restored.includes("(__init__, __all__, __getattr__) and __slots__."));
  assert.ok(restored.includes("def __init__(self)"));
  assert.ok(restored.includes("if __name__ == '__main__': Path(__file__)."));
  assert.ok(restored.includes("\nif __name__ == '__main__': Path(__file__).\n"));
  assert.ok(restored.includes("Keep **all** tests green and **next** batch concise."));
});

test("test_restoreDunderIdentifiers_fences", () => {
  const raw = "Inline `**init**` stays literal.\n```md\n**init**\n```\nOutside **getattr** fixes.";
  const out = MarkdownTurnSanitizer.restoreDunderIdentifiers(raw);
  assert.ok(out.includes("Inline `**init**` stays literal."));
  assert.ok(out.includes("```md\n**init**\n```"));
  assert.ok(out.includes("Outside __getattr__ fixes."));
});

test("test_sanitizeResponseMarkdown_full", () => {
  assert.equal(MarkdownTurnSanitizer.formatInlineBold("init", "def ", "(self)"), "__init__");
  assert.equal(MarkdownTurnSanitizer.formatInlineBold("important", "Very ", " note"), "**important**");

  const raw = "pack_01.txt\n\nWire **getattr** and **imports** cleanly.";
  const cleaned = MarkdownTurnSanitizer.sanitizeResponseMarkdown(raw, { chipNames: ["pack_01.txt"] });
  assert.equal(cleaned, "Wire __getattr__ and __imports__ cleanly.");

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/MarkdownTurnSanitizer.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "MarkdownTurnSanitizer.js"),
    []
  );
});
