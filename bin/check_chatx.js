#!/usr/bin/env node
/**
 * Zero-CWD static verifier for the MetaClaw gemx Chrome MV3 extension.
 * Validates manifest.json, package.json, data/gemx_defaults.json, syntax-checks
 * all ES6 modules, and optionally enforces 1-line JSDoc via --check-jsdoc.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { ManifestPermissionValidator } from "../lib/javascript/mxy/chatx/ManifestPermissionValidator.js";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const PROJECT_ROOT = path.resolve(path.dirname(SCRIPT_FILE), "..");

const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);
const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "!",
  "&",
  "|",
  "?",
  "+",
  "-",
  "*",
  "%",
  "~",
  "^",
  "<",
  ">",
]);
const NON_METHOD_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "with",
  "function",
  "class",
  "return",
  "throw",
]);

/** Recursively collects sorted .js file paths beneath dirPath, skipping hidden dirs and node_modules. */
export function collectJsFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(full);
    }
  }
  return results.sort();
}

/** Validates manifest.json, data/gemx_defaults.json, service_worker, and content_script paths. */
export function validateManifest(projectRoot = PROJECT_ROOT) {
  const manifestPath = path.join(projectRoot, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json at ${manifestPath}`);
  }
  const manifest = ManifestPermissionValidator.validateManifest(
    JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  );
  const defaultsPath = path.join(projectRoot, "data", "gemx_defaults.json");
  if (!fs.existsSync(defaultsPath)) {
    throw new Error(`Missing data/gemx_defaults.json at ${defaultsPath}`);
  }
  JSON.parse(fs.readFileSync(defaultsPath, "utf8"));

  const extDir = path.join(projectRoot, "ext");
  if (fs.existsSync(extDir)) {
    const swPath = path.join(projectRoot, manifest.background.service_worker);
    if (!fs.existsSync(swPath)) {
      throw new Error(`Service worker file missing: ${swPath}`);
    }
    for (const cs of manifest.content_scripts || []) {
      for (const jsRel of cs.js || []) {
        const csPath = path.join(projectRoot, jsRel);
        if (!fs.existsSync(csPath)) {
          throw new Error(`Content script missing: ${csPath}`);
        }
      }
    }
  }
  return manifest;
}

function _resolveExplicitGemxFiles(projectRoot, rawFiles, prodOnly = false) {
  const rootAbs = path.resolve(projectRoot);
  const seen = new Set();
  const resolved = [];
  for (const raw of rawFiles) {
    const clean = String(raw || "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!clean) continue;
    const stripped = clean.startsWith("gemx/") ? clean.slice(5) : clean;
    const abs = path.isAbsolute(clean) ? path.resolve(clean) : path.resolve(rootAbs, stripped);
    const rel = path.relative(rootAbs, abs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !abs.endsWith(".js")) continue;
    if (prodOnly && !/^(?:bin|ext|lib\/javascript\/mxy\/chatx)\//.test(rel)) continue;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile() && !seen.has(abs)) {
      seen.add(abs);
      resolved.push(abs);
    }
  }
  return resolved;
}

function _isSwMethodDefinition(tokens, idx) {
  const prev = idx > 0 ? tokens[idx - 1] : null;
  const memberPfx =
    prev &&
    ((prev.type === "punct" && (prev.value === "{" || prev.value === "," || prev.value === ";")) ||
      (prev.type === "ident" && ["static", "async", "get", "set"].includes(prev.value)));
  if (!memberPfx) return false;
  let pDepth = 1;
  let scan = idx + 2;
  while (scan < tokens.length && pDepth > 0) {
    if (tokens[scan].type === "punct" && tokens[scan].value === "(") pDepth += 1;
    else if (tokens[scan].type === "punct" && tokens[scan].value === ")") pDepth -= 1;
    scan += 1;
  }
  return Boolean(tokens[scan] && tokens[scan].type === "punct" && tokens[scan].value === "{");
}

function _scanSwModuleImports(sourceText, relPath) {
  const { tokens } = _tokenizeJsWithJsDoc(sourceText);
  const staticSpecs = [];
  const violations = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const next = i + 1 < tokens.length ? tokens[i + 1] : null;
    if (tok.type === "ident" && tok.value === "import") {
      if (next && next.type === "punct" && next.value === ".") continue;
      if (
        next &&
        next.type === "punct" &&
        next.value === "(" &&
        !(prev && prev.type === "punct" && prev.value === ".") &&
        !_isSwMethodDefinition(tokens, i)
      ) {
        violations.push({
          kind: "DYNAMIC_IMPORT",
          relPath,
          line: tok.line,
          reason: "Dynamic import() is disallowed on MV3 ServiceWorkerGlobalScope.",
        });
        continue;
      }
      if (tok.depth === 0 && next && next.type === "str" && next.text !== undefined) {
        staticSpecs.push({ specifier: next.text, line: next.line });
        continue;
      }
    }
    if (
      tok.depth === 0 &&
      tok.type === "ident" &&
      (tok.value === "import" || tok.value === "export")
    ) {
      if (
        tok.value === "export" &&
        !(
          (next && next.type === "punct" && (next.value === "*" || next.value === "{")) ||
          (next && next.type === "ident" && next.value === "type")
        )
      ) {
        continue;
      }
      for (let k = i + 1; k < tokens.length; k++) {
        const t = tokens[k];
        if (t.depth === 0 && t.type === "punct" && t.value === ";") break;
        if (
          k > i + 1 &&
          t.depth === 0 &&
          t.type === "ident" &&
          ["import", "export", "const", "class"].includes(t.value)
        ) {
          break;
        }
        if (
          t.depth === 0 &&
          t.type === "ident" &&
          t.value === "from" &&
          tokens[k + 1]?.type === "str" &&
          tokens[k + 1]?.text !== undefined
        ) {
          staticSpecs.push({ specifier: tokens[k + 1].text, line: tokens[k + 1].line });
          break;
        }
      }
    }
  }
  return { staticSpecs, violations };
}

/** Verifies background.js and all transitive MV3 service-worker ES6 modules avoid dynamic import(). */
export function checkServiceWorkerImports(projectRoot = PROJECT_ROOT, opts = {}) {
  const rootAbs = path.resolve(projectRoot);
  const manifestPath = path.join(rootAbs, "manifest.json");
  if (!fs.existsSync(manifestPath)) return { ok: true, visitedFiles: [], violations: [] };
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const swRel = String(manifest?.background?.service_worker || "").trim().replace(/\\/g, "/");
  if (!swRel) return { ok: true, visitedFiles: [], violations: [] };

  const entryAbs = path.resolve(rootAbs, swRel);
  if (!fs.existsSync(entryAbs)) return { ok: true, visitedFiles: [], violations: [] };

  const visited = new Set();
  const violations = [];
  const queue = [{ absPath: entryAbs, importerRel: "manifest.json", line: 1 }];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur.absPath)) continue;
    const curRel = path.relative(rootAbs, cur.absPath).replace(/\\/g, "/");
    if (!fs.existsSync(cur.absPath)) {
      violations.push({
        kind: "MISSING_MODULE",
        relPath: cur.importerRel,
        line: cur.line,
        reason: `Service worker module missing on disk: ${curRel}`,
      });
      continue;
    }
    visited.add(cur.absPath);
    const scanned = _scanSwModuleImports(fs.readFileSync(cur.absPath, "utf8"), curRel);
    violations.push(...scanned.violations);
    for (const item of scanned.staticSpecs) {
      const spec = String(item.specifier || "");
      if (!spec.startsWith("./") && !spec.startsWith("../")) {
        violations.push({
          kind: "UNSUPPORTED_SPECIFIER",
          relPath: curRel,
          line: item.line,
          reason: `Non-relative ES6 specifier '${spec}' is disallowed in MV3 service worker.`,
        });
        continue;
      }
      const nextAbs = path.resolve(path.dirname(cur.absPath), spec);
      const relOut = path.relative(rootAbs, nextAbs).replace(/\\/g, "/");
      if (relOut.startsWith("..") || path.isAbsolute(relOut)) {
        violations.push({
          kind: "ESCAPED_SPECIFIER",
          relPath: curRel,
          line: item.line,
          reason: `Service worker import '${spec}' escapes extension root.`,
        });
        continue;
      }
      if (!visited.has(nextAbs)) queue.push({ absPath: nextAbs, importerRel: curRel, line: item.line });
    }
  }
  if (violations.length > 0 && opts.throwOnViolation !== false) {
    const lines = violations.map((v) => `  - ${v.relPath}:${v.line} [${v.kind}]: ${v.reason}`);
    throw new Error(
      `MV3 service-worker static import check failed (${violations.length} violation(s)):\n${lines.join("\n")}`
    );
  }
  return {
    ok: violations.length === 0,
    visitedFiles: Array.from(visited).map((p) => path.relative(rootAbs, p).replace(/\\/g, "/")),
    violations,
  };
}

/** Validates ES6 module syntax across bin/, ext/, lib/, and tests/ (or explicit opts.files). */
export function checkAllJsSyntax(projectRoot = PROJECT_ROOT, opts = {}) {
  const files = Array.isArray(opts?.files)
    ? _resolveExplicitGemxFiles(projectRoot, opts.files, false)
    : ["bin", "ext", "lib", "tests"].flatMap((d) => collectJsFiles(path.join(projectRoot, d)));
  if (files.length === 0) return 0;

  const vmMod =
    typeof process.getBuiltinModule === "function" ? process.getBuiltinModule("node:vm") : null;
  if (typeof vmMod?.SourceTextModule === "function") {
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8").replace(/^#![^\r\n]*/, "");
      try {
        new vmMod.SourceTextModule(src, { identifier: file });
      } catch (err) {
        const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
        const detail = res.status !== 0 && res.stderr ? res.stderr : String(err?.message || err);
        throw new Error(`Syntax error in ${path.relative(projectRoot, file)}:\n${detail}`);
      }
    }
    return files.length;
  }

  const batchRunner = [
    'import fs from "node:fs"; import vm from "node:vm";',
    'for (const file of JSON.parse(fs.readFileSync(0, "utf8"))) {',
    '  const src = fs.readFileSync(file, "utf8").replace(/^#![^\\r\\n]*/, "");',
    "  try { new vm.SourceTextModule(src, { identifier: file }); }",
    '  catch (err) { process.stdout.write(JSON.stringify({ file, error: String(err?.message || err) })); process.exit(2); }',
    "}",
  ].join("\n");
  const batchRes = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-vm-modules", "--input-type=module", "-e", batchRunner],
    { input: JSON.stringify(files), encoding: "utf8" }
  );
  if (batchRes.status === 0) return files.length;

  let failedFile = null;
  let vmErrMsg = "";
  try {
    const parsed = JSON.parse(String(batchRes.stdout || "").trim());
    failedFile = parsed?.file || null;
    vmErrMsg = String(parsed?.error || "");
  } catch (_) {}

  for (const file of failedFile ? [failedFile] : files) {
    const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (res.status !== 0) {
      throw new Error(`Syntax error in ${path.relative(projectRoot, file)}:\n${res.stderr}`);
    }
  }
  if (failedFile) {
    throw new Error(`Syntax error in ${path.relative(projectRoot, failedFile)}:\n${vmErrMsg}`);
  }
  return files.length;
}

function _tokenizeJsWithJsDoc(sourceText) {
  const src = String(sourceText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const n = src.length;
  const tokens = [];
  const jsdocByEndLine = new Map();

  let i = 0;
  let line = 1;
  let braceDepth = 0;
  let lastSig = null;
  const templateBraceStack = [];

  const canStartRegex = () => {
    if (!lastSig) return true;
    if (lastSig.type === "ident") {
      return REGEX_PRECEDING_KEYWORDS.has(lastSig.value);
    }
    return REGEX_PRECEDING_PUNCT.has(lastSig.value);
  };

  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : "";

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\f") {
      i += 1;
      continue;
    }

    if (i === 0 && ch === "#" && next === "!") {
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      const isJsDoc = i + 2 < n && src[i + 2] === "*" && src[i + 3] !== "/";
      const startLine = line;
      const startIdx = i;
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") line += 1;
        i += 1;
      }
      if (i < n) i += 2;
      const endLine = line;
      if (isJsDoc) {
        const rawComment = src.slice(startIdx, i).trim();
        const inner = rawComment.slice(3, -2).trim();
        jsdocByEndLine.set(endLine, {
          startLine,
          endLine,
          isSingleLine: startLine === endLine,
          nonEmpty: inner.length > 0,
        });
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const tokLine = line;
      let strBody = "";
      i += 1;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") {
          i += 1;
          if (i < n) {
            if (src[i] === "\n") line += 1;
            strBody += src[i];
          }
        } else {
          if (src[i] === "\n") line += 1;
          strBody += src[i];
        }
        i += 1;
      }
      if (i < n) i += 1;
      const tok = { type: "str", value: quote, text: strBody, line: tokLine, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    if (ch === "`") {
      const tokLine = line;
      i += 1;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") {
          i += 1;
          if (i < n && src[i] === "\n") line += 1;
          i += 1;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "{") {
          templateBraceStack.push(braceDepth);
          braceDepth += 1;
          i += 2;
          break;
        }
        if (src[i] === "\n") line += 1;
        i += 1;
      }
      if (src[i] === "`") {
        i += 1;
      }
      const tok = { type: "tmpl", value: "`", line: tokLine, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    if (
      ch === "}" &&
      templateBraceStack.length > 0 &&
      braceDepth === templateBraceStack[templateBraceStack.length - 1] + 1
    ) {
      templateBraceStack.pop();
      braceDepth -= 1;
      i += 1;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") {
          i += 1;
          if (i < n && src[i] === "\n") line += 1;
          i += 1;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "{") {
          templateBraceStack.push(braceDepth);
          braceDepth += 1;
          i += 2;
          break;
        }
        if (src[i] === "\n") line += 1;
        i += 1;
      }
      if (src[i] === "`") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && canStartRegex()) {
      const tokLine = line;
      i += 1;
      let inCharClass = false;
      while (i < n) {
        const rc = src[i];
        if (rc === "\\") {
          i += 2;
          continue;
        }
        if (rc === "[") inCharClass = true;
        else if (rc === "]") inCharClass = false;
        else if (rc === "/" && !inCharClass) {
          i += 1;
          while (i < n && /[a-z]/i.test(src[i])) i += 1;
          break;
        } else if (rc === "\n") {
          line += 1;
          break;
        }
        i += 1;
      }
      const tok = { type: "regex", value: "/", line: tokLine, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    if (IDENT_START_RE.test(ch) || (ch === "#" && IDENT_START_RE.test(next))) {
      const startIdx = i;
      const tokLine = line;
      i += 1;
      while (i < n && IDENT_PART_RE.test(src[i])) i += 1;
      const val = src.slice(startIdx, i);
      const tok = { type: "ident", value: val, line: tokLine, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const tokLine = line;
      i += 1;
      while (i < n && /[0-9a-fA-FxXoObBn_.]/.test(src[i])) i += 1;
      const tok = { type: "num", value: "0", line: tokLine, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      continue;
    }

    if (ch === "=" && next === ">") {
      const tok = { type: "punct", value: "=>", line, depth: braceDepth };
      tokens.push(tok);
      lastSig = tok;
      i += 2;
      continue;
    }

    const tokLine = line;
    const tokDepth = braceDepth;
    if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
    }
    const tok = { type: "punct", value: ch, line: tokLine, depth: tokDepth };
    tokens.push(tok);
    lastSig = tok;
    i += 1;
  }

  return { tokens, jsdocByEndLine };
}

function _checkSymbolJsDoc(jsdocByEndLine, declLine, relPath, symbolLabel, violations) {
  const doc = jsdocByEndLine.get(declLine - 1);
  if (!doc || !doc.nonEmpty) {
    violations.push({
      relPath,
      line: declLine,
      symbol: symbolLabel,
      reason: "Missing 1-line /** ... */ JSDoc immediately above declaration.",
    });
    return;
  }
  if (!doc.isSingleLine) {
    violations.push({
      relPath,
      line: declLine,
      symbol: symbolLabel,
      reason: "Multi-line JSDoc found; public declarations must use 1-line /** ... */ JSDoc.",
    });
  }
}

/** Scans ES6 module sourceText and returns missing or multi-line JSDoc violations on public symbols. */
export function findJsDocViolationsInSource(sourceText, relPath = "module.js") {
  const { tokens, jsdocByEndLine } = _tokenizeJsWithJsDoc(sourceText);
  const violations = [];
  let activeClass = null;
  let atClassMemberBoundary = false;

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];

    if (activeClass && tok.type === "punct" && tok.value === "}" && tok.depth === 1) {
      activeClass = null;
      atClassMemberBoundary = false;
      continue;
    }

    if (tok.depth === 0) {
      if (tok.type === "ident" && tok.value === "export") {
        const declLine = tok.line;
        let cur = idx + 1;
        if (tokens[cur] && tokens[cur].type === "ident" && tokens[cur].value === "default") {
          cur += 1;
        }
        if (tokens[cur] && tokens[cur].type === "ident" && tokens[cur].value === "class") {
          const nameTok = tokens[cur + 1];
          if (nameTok && nameTok.type === "ident" && !nameTok.value.startsWith("_")) {
            _checkSymbolJsDoc(
              jsdocByEndLine,
              declLine,
              relPath,
              `class ${nameTok.value}`,
              violations
            );
            let braceIdx = cur + 2;
            while (
              braceIdx < tokens.length &&
              !(tokens[braceIdx].type === "punct" && tokens[braceIdx].value === "{" && tokens[braceIdx].depth === 0)
            ) {
              braceIdx += 1;
            }
            if (braceIdx < tokens.length) {
              activeClass = nameTok.value;
              atClassMemberBoundary = true;
              idx = braceIdx;
              continue;
            }
          }
        }
        if (tokens[cur] && tokens[cur].type === "ident" && tokens[cur].value === "async") {
          cur += 1;
        }
        if (tokens[cur] && tokens[cur].type === "ident" && tokens[cur].value === "function") {
          cur += 1;
          if (tokens[cur] && tokens[cur].type === "punct" && tokens[cur].value === "*") {
            cur += 1;
          }
          const fnTok = tokens[cur];
          if (fnTok && fnTok.type === "ident" && !fnTok.value.startsWith("_")) {
            _checkSymbolJsDoc(
              jsdocByEndLine,
              declLine,
              relPath,
              `function ${fnTok.value}`,
              violations
            );
          }
          idx = cur;
          continue;
        }
        if (
          tokens[cur] &&
          tokens[cur].type === "ident" &&
          (tokens[cur].value === "const" || tokens[cur].value === "let")
        ) {
          const varTok = tokens[cur + 1];
          const eqTok = tokens[cur + 2];
          if (
            varTok &&
            varTok.type === "ident" &&
            !varTok.value.startsWith("_") &&
            eqTok &&
            eqTok.type === "punct" &&
            eqTok.value === "="
          ) {
            let rhs = cur + 3;
            if (tokens[rhs] && tokens[rhs].type === "ident" && tokens[rhs].value === "async") {
              rhs += 1;
            }
            let isExportedFn = false;
            if (tokens[rhs] && tokens[rhs].type === "ident" && tokens[rhs].value === "function") {
              isExportedFn = true;
            } else if (
              tokens[rhs] &&
              tokens[rhs].type === "ident" &&
              tokens[rhs + 1] &&
              tokens[rhs + 1].type === "punct" &&
              tokens[rhs + 1].value === "=>"
            ) {
              isExportedFn = true;
            } else if (tokens[rhs] && tokens[rhs].type === "punct" && tokens[rhs].value === "(") {
              let pDepth = 1;
              let scan = rhs + 1;
              while (scan < tokens.length && pDepth > 0) {
                if (tokens[scan].type === "punct" && tokens[scan].value === "(") pDepth += 1;
                else if (tokens[scan].type === "punct" && tokens[scan].value === ")") pDepth -= 1;
                scan += 1;
              }
              if (tokens[scan] && tokens[scan].type === "punct" && tokens[scan].value === "=>") {
                isExportedFn = true;
              }
            }
            if (isExportedFn) {
              _checkSymbolJsDoc(
                jsdocByEndLine,
                declLine,
                relPath,
                `export const ${varTok.value}`,
                violations
              );
            }
          }
        }
      } else if (tok.type === "ident" && tok.value === "class") {
        const nameTok = tokens[idx + 1];
        if (nameTok && nameTok.type === "ident" && !nameTok.value.startsWith("_")) {
          _checkSymbolJsDoc(
            jsdocByEndLine,
            tok.line,
            relPath,
            `class ${nameTok.value}`,
            violations
          );
          let braceIdx = idx + 2;
          while (
            braceIdx < tokens.length &&
            !(tokens[braceIdx].type === "punct" && tokens[braceIdx].value === "{" && tokens[braceIdx].depth === 0)
          ) {
            braceIdx += 1;
          }
          if (braceIdx < tokens.length) {
            activeClass = nameTok.value;
            atClassMemberBoundary = true;
            idx = braceIdx;
            continue;
          }
        }
      }
      continue;
    }

    if (activeClass && tok.depth === 1) {
      if (tok.type === "punct" && tok.value === ";") {
        atClassMemberBoundary = true;
        continue;
      }
      if (!atClassMemberBoundary) {
        continue;
      }

      const declLine = tok.line;
      let cur = idx;
      if (
        tokens[cur] &&
        tokens[cur].type === "ident" &&
        tokens[cur].value === "static" &&
        !(tokens[cur + 1] && tokens[cur + 1].type === "punct" && tokens[cur + 1].value === "(")
      ) {
        cur += 1;
      }
      if (
        tokens[cur] &&
        tokens[cur].type === "ident" &&
        tokens[cur].value === "async" &&
        !(tokens[cur + 1] && tokens[cur + 1].type === "punct" && tokens[cur + 1].value === "(")
      ) {
        cur += 1;
      }
      if (
        tokens[cur] &&
        tokens[cur].type === "ident" &&
        (tokens[cur].value === "get" || tokens[cur].value === "set") &&
        tokens[cur + 1] &&
        tokens[cur + 1].type === "ident"
      ) {
        cur += 1;
      }
      if (tokens[cur] && tokens[cur].type === "punct" && tokens[cur].value === "*") {
        cur += 1;
      }

      const memberTok = tokens[cur];
      const nextTok = tokens[cur + 1];
      if (
        memberTok &&
        memberTok.type === "ident" &&
        nextTok &&
        nextTok.type === "punct" &&
        nextTok.value === "(" &&
        !NON_METHOD_KEYWORDS.has(memberTok.value)
      ) {
        if (!memberTok.value.startsWith("_") && !memberTok.value.startsWith("#")) {
          _checkSymbolJsDoc(
            jsdocByEndLine,
            declLine,
            relPath,
            `${activeClass}.${memberTok.value}`,
            violations
          );
        }
        let pDepth = 1;
        let scan = cur + 2;
        while (scan < tokens.length && pDepth > 0) {
          if (tokens[scan].type === "punct" && tokens[scan].value === "(") pDepth += 1;
          else if (tokens[scan].type === "punct" && tokens[scan].value === ")") pDepth -= 1;
          scan += 1;
        }
        if (
          tokens[scan] &&
          tokens[scan].type === "punct" &&
          tokens[scan].value === "{" &&
          tokens[scan].depth === 1
        ) {
          let mScan = scan + 1;
          while (
            mScan < tokens.length &&
            !(tokens[mScan].type === "punct" && tokens[mScan].value === "}" && tokens[mScan].depth === 2)
          ) {
            mScan += 1;
          }
          atClassMemberBoundary = true;
          idx = mScan;
          continue;
        }
      }
      atClassMemberBoundary = false;
    }
  }

  return violations;
}

/** Verifies 1-line JSDoc coverage across gemx non-test ES6 modules (or explicit opts.files). */
export function checkJsDocCoverage(projectRoot = PROJECT_ROOT, opts = {}) {
  const relDirs = Array.isArray(opts.relDirs)
    ? opts.relDirs
    : ["bin", "ext", "lib/javascript/mxy/chatx"];
  const explicitFiles = Array.isArray(opts.files)
    ? opts.productionOnly
      ? _resolveExplicitGemxFiles(projectRoot, opts.files, true)
      : opts.files.map((f) => (path.isAbsolute(f) ? f : path.join(projectRoot, f)))
    : null;
  const files = explicitFiles
    ? explicitFiles
    : relDirs.flatMap((d) => collectJsFiles(path.join(projectRoot, d)));

  const allViolations = [];
  for (const absFile of files) {
    if (!fs.existsSync(absFile)) continue;
    const relPath = path.relative(projectRoot, absFile);
    const src = fs.readFileSync(absFile, "utf8");
    allViolations.push(...findJsDocViolationsInSource(src, relPath));
  }

  if (allViolations.length > 0 && opts.throwOnViolation !== false) {
    const formatted = allViolations
      .map((v) => `  - ${v.relPath}:${v.line} (${v.symbol}): ${v.reason}`)
      .join("\n");
    throw new Error(`JSDoc check failed (${allViolations.length} violation(s)):\n${formatted}`);
  }
  return { checkedFiles: files.length, violations: allViolations };
}

/** CLI entrypoint validating manifest, SW static imports, JS syntax, and optional --check-jsdoc. */
export function main(argv = process.argv.slice(2)) {
  const args = Array.isArray(argv) ? argv : [];
  const filesFlagIdx = args.indexOf("--files");
  const explicitList =
    filesFlagIdx !== -1 && filesFlagIdx + 1 < args.length
      ? String(args[filesFlagIdx + 1] || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
  const manifest = validateManifest(PROJECT_ROOT);
  const swRes = checkServiceWorkerImports(PROJECT_ROOT);
  const checkedCount = checkAllJsSyntax(
    PROJECT_ROOT,
    explicitList !== null ? { files: explicitList } : {}
  );

  let jsdocSuffix = "";
  if (args.includes("--check-jsdoc")) {
    const jsdocRes = checkJsDocCoverage(PROJECT_ROOT, {
      files: explicitList,
      productionOnly: explicitList !== null,
      throwOnViolation: true,
    });
    jsdocSuffix = `, 1-line JSDoc verified across ${jsdocRes.checkedFiles} module(s)`;
  }
  console.log(
    `[check-gemx OK] ${manifest.name} v${manifest.version} — ${checkedCount} JS module(s) verified, ${swRes.visitedFiles.length} SW static${jsdocSuffix}.`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_FILE) {
  try {
    main();
  } catch (err) {
    console.error(`[check-gemx ERROR] ${err.message}`);
    process.exit(1);
  }
}
