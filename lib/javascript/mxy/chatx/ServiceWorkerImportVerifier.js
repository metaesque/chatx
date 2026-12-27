import fs from "node:fs";
import path from "node:path";

const IDENT_START_RE = /[A-Za-z_$]/;
const IDENT_PART_RE = /[A-Za-z0-9_$]/;
const REGEX_KEYWORDS = new Set([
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
const REGEX_PUNCT = new Set([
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

/** Verifies MV3 service-worker transitive ES6 modules contain zero dynamic import() calls. */
export class ServiceWorkerImportVerifier {
  /** Tokenizes ES6 source while skipping comments, strings, templates, and regex literals. */
  static tokenizeModuleSource(sourceText = "") {
    const src = String(sourceText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const tokens = [];
    const tmplStack = [];
    let i = 0;
    let line = 1;
    let depth = 0;
    let lastSig = null;

    while (i < src.length) {
      const ch = src[i];
      const next = i + 1 < src.length ? src[i + 1] : "";
      if (ch === "\n") {
        line += 1;
        i += 1;
        continue;
      }
      if (ch === " " || ch === "\t" || ch === "\f") {
        i += 1;
        continue;
      }
      if ((i === 0 && ch === "#" && next === "!") || (ch === "/" && next === "/")) {
        while (i < src.length && src[i] !== "\n") i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        i += 2;
        while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
          if (src[i] === "\n") line += 1;
          i += 1;
        }
        i = Math.min(src.length, i + 2);
        continue;
      }
      const litNext = ServiceWorkerImportVerifier._consumeLiteralToken(
        src,
        i,
        line,
        depth,
        lastSig,
        tmplStack,
        tokens
      );
      if (litNext !== null) {
        i = litNext.index;
        line = litNext.line;
        depth = litNext.depth;
        lastSig = litNext.lastSig;
        continue;
      }
      const step = ServiceWorkerImportVerifier._consumeAtomToken(src, i, line, depth, tokens);
      i = step.index;
      depth = step.depth;
      lastSig = step.lastSig;
    }
    return tokens;
  }

  /** Extracts static ES6 import/export specifiers and dynamic import() violations from source. */
  static inspectSourceImports(sourceText = "", relPath = "module.js") {
    const tokens = ServiceWorkerImportVerifier.tokenizeModuleSource(sourceText);
    const staticSpecifiers = [];
    const dynamicViolations = [];

    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      const prev = idx > 0 ? tokens[idx - 1] : null;
      const next = idx + 1 < tokens.length ? tokens[idx + 1] : null;

      if (tok.type === "ident" && tok.value === "import") {
        if (next && next.type === "punct" && next.value === ".") {
          continue;
        }
        if (
          next &&
          next.type === "punct" &&
          next.value === "(" &&
          !(prev && prev.type === "punct" && prev.value === ".") &&
          !ServiceWorkerImportVerifier._isMethodDefinitionAt(tokens, idx)
        ) {
          dynamicViolations.push({
            kind: "DYNAMIC_IMPORT",
            relPath,
            line: tok.line,
            reason: "Dynamic import() is disallowed on MV3 ServiceWorkerGlobalScope.",
          });
          continue;
        }
        if (tok.depth === 0) {
          const spec = ServiceWorkerImportVerifier._readStaticSpecifier(tokens, idx, false);
          if (spec) staticSpecifiers.push(spec);
        }
      } else if (tok.type === "ident" && tok.value === "export" && tok.depth === 0) {
        const spec = ServiceWorkerImportVerifier._readStaticSpecifier(tokens, idx, true);
        if (spec) staticSpecifiers.push(spec);
      }
    }
    return { staticSpecifiers, dynamicViolations };
  }

  /** Traverses manifest.background.service_worker and transitive ES6 imports fail-closed. */
  static verifyServiceWorkerGraph(projectRoot, opts = {}) {
    const rootAbs = path.resolve(String(projectRoot || "."));
    const existsFn = typeof opts.existsFn === "function" ? opts.existsFn : (p) => fs.existsSync(p);
    const readTextFn =
      typeof opts.readTextFn === "function" ? opts.readTextFn : (p) => fs.readFileSync(p, "utf8");
    const entryRel = ServiceWorkerImportVerifier._resolveEntryRelPath(
      rootAbs,
      opts,
      existsFn,
      readTextFn
    );
    const entryAbs = path.resolve(rootAbs, entryRel);
    const visited = new Set();
    const violations = [];
    const queue = [{ absPath: entryAbs, importerRel: "manifest.json", line: 1 }];

    while (queue.length > 0) {
      const cur = queue.shift();
      if (visited.has(cur.absPath)) continue;
      const curRel = path.relative(rootAbs, cur.absPath).replace(/\\/g, "/");
      if (!existsFn(cur.absPath)) {
        violations.push({
          kind: "MISSING_MODULE",
          relPath: cur.importerRel,
          line: cur.line,
          reason: `Service worker module missing on disk: ${curRel}`,
        });
        continue;
      }
      visited.add(cur.absPath);
      const parsed = ServiceWorkerImportVerifier.inspectSourceImports(
        readTextFn(cur.absPath),
        curRel
      );
      violations.push(...parsed.dynamicViolations);
      ServiceWorkerImportVerifier._enqueueSpecifiers(
        rootAbs,
        cur.absPath,
        curRel,
        parsed.staticSpecifiers,
        visited,
        queue,
        violations
      );
    }

    const ok = violations.length === 0;
    if (!ok && opts.throwOnViolation !== false) {
      const lines = violations.map((v) => `  - ${v.relPath}:${v.line} [${v.kind}]: ${v.reason}`);
      throw new Error(
        `MV3 service-worker static import check failed (${violations.length} violation(s)):\n` +
          lines.join("\n")
      );
    }
    return {
      ok,
      visitedFiles: Array.from(visited).map((p) => path.relative(rootAbs, p).replace(/\\/g, "/")),
      violations,
    };
  }

  static _resolveEntryRelPath(rootAbs, opts, existsFn, readTextFn) {
    if (opts.entryRelPath) return String(opts.entryRelPath).replace(/\\/g, "/");
    const manifestPath = path.join(rootAbs, "manifest.json");
    if (!existsFn(manifestPath)) {
      throw new Error(`Missing manifest.json at ${manifestPath}`);
    }
    const manifest = JSON.parse(readTextFn(manifestPath));
    const swRel = String(manifest?.background?.service_worker || "").trim();
    if (!swRel) {
      throw new Error("manifest.json missing background.service_worker.");
    }
    return swRel.replace(/\\/g, "/");
  }

  static _enqueueSpecifiers(rootAbs, curAbs, curRel, specs, visited, queue, violations) {
    const dirAbs = path.dirname(curAbs);
    for (const item of specs) {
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
      const nextAbs = path.resolve(dirAbs, spec);
      const relToRoot = path.relative(rootAbs, nextAbs).replace(/\\/g, "/");
      if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
        violations.push({
          kind: "ESCAPED_SPECIFIER",
          relPath: curRel,
          line: item.line,
          reason: `Service worker import '${spec}' escapes extension root.`,
        });
        continue;
      }
      if (!visited.has(nextAbs)) {
        queue.push({ absPath: nextAbs, importerRel: curRel, line: item.line });
      }
    }
  }

  static _isMethodDefinitionAt(tokens, importIdx) {
    const prev = importIdx > 0 ? tokens[importIdx - 1] : null;
    const isMemberPrefix =
      prev &&
      ((prev.type === "punct" && (prev.value === "{" || prev.value === "," || prev.value === ";")) ||
        (prev.type === "ident" &&
          (prev.value === "static" ||
            prev.value === "async" ||
            prev.value === "get" ||
            prev.value === "set")));
    if (!isMemberPrefix) return false;
    let pDepth = 1;
    let scan = importIdx + 2;
    while (scan < tokens.length && pDepth > 0) {
      if (tokens[scan].type === "punct" && tokens[scan].value === "(") pDepth += 1;
      else if (tokens[scan].type === "punct" && tokens[scan].value === ")") pDepth -= 1;
      scan += 1;
    }
    return Boolean(tokens[scan] && tokens[scan].type === "punct" && tokens[scan].value === "{");
  }

  static _readStaticSpecifier(tokens, startIdx, isExport) {
    const first = tokens[startIdx + 1];
    if (!first) return null;
    if (!isExport && first.type === "str") {
      return { specifier: first.value, line: first.line };
    }
    if (
      isExport &&
      !(
        (first.type === "punct" && (first.value === "*" || first.value === "{")) ||
        (first.type === "ident" && first.value === "type")
      )
    ) {
      return null;
    }
    for (let k = startIdx + 1; k < tokens.length; k++) {
      const t = tokens[k];
      if (t.type === "punct" && t.value === ";" && t.depth === 0) break;
      if (
        k > startIdx + 1 &&
        t.depth === 0 &&
        t.type === "ident" &&
        (t.value === "import" || t.value === "export" || t.value === "const" || t.value === "class")
      ) {
        break;
      }
      if (
        t.depth === 0 &&
        t.type === "ident" &&
        t.value === "from" &&
        tokens[k + 1] &&
        tokens[k + 1].type === "str"
      ) {
        return { specifier: tokens[k + 1].value, line: tokens[k + 1].line };
      }
    }
    return null;
  }

  static _canStartRegex(lastSig) {
    if (!lastSig) return true;
    if (lastSig.type === "ident") return REGEX_KEYWORDS.has(lastSig.value);
    return REGEX_PUNCT.has(lastSig.value);
  }

  static _consumeLiteralToken(src, i, line, depth, lastSig, tmplStack, tokens) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const tokLine = line;
      let cur = i + 1;
      let out = "";
      while (cur < src.length && src[cur] !== ch) {
        if (src[cur] === "\\") {
          cur += 1;
          if (cur < src.length) {
            if (src[cur] === "\n") line += 1;
            out += src[cur];
          }
        } else {
          if (src[cur] === "\n") line += 1;
          out += src[cur];
        }
        cur += 1;
      }
      const tok = { type: "str", value: out, line: tokLine, depth };
      tokens.push(tok);
      return { index: Math.min(src.length, cur + 1), line, depth, lastSig: tok };
    }
    if (
      ch === "`" ||
      (ch === "}" && tmplStack.length > 0 && depth === tmplStack[tmplStack.length - 1] + 1)
    ) {
      if (ch === "}") {
        tmplStack.pop();
        depth -= 1;
      }
      const tokLine = line;
      let cur = i + 1;
      while (cur < src.length && src[cur] !== "`") {
        if (src[cur] === "\\") {
          if (cur + 1 < src.length && src[cur + 1] === "\n") line += 1;
          cur += 2;
          continue;
        }
        if (src[cur] === "$" && src[cur + 1] === "{") {
          tmplStack.push(depth);
          depth += 1;
          cur += 2;
          const tok = { type: "tmpl", value: "${", line: tokLine, depth };
          tokens.push(tok);
          return { index: cur, line, depth, lastSig: { type: "punct", value: "{" } };
        }
        if (src[cur] === "\n") line += 1;
        cur += 1;
      }
      const tok = { type: "tmpl", value: "`", line: tokLine, depth };
      tokens.push(tok);
      return { index: Math.min(src.length, cur + 1), line, depth, lastSig: tok };
    }
    if (ch === "/" && ServiceWorkerImportVerifier._canStartRegex(lastSig)) {
      const tokLine = line;
      let cur = i + 1;
      let inClass = false;
      while (cur < src.length) {
        if (src[cur] === "\\") {
          cur += 2;
          continue;
        }
        if (src[cur] === "[") inClass = true;
        else if (src[cur] === "]") inClass = false;
        else if (src[cur] === "/" && !inClass) {
          cur += 1;
          while (cur < src.length && /[a-z]/i.test(src[cur])) cur += 1;
          break;
        } else if (src[cur] === "\n") {
          line += 1;
          break;
        }
        cur += 1;
      }
      const tok = { type: "regex", value: "/", line: tokLine, depth };
      tokens.push(tok);
      return { index: cur, line, depth, lastSig: tok };
    }
    return null;
  }

  static _consumeAtomToken(src, i, line, depth, tokens) {
    const ch = src[i];
    const next = i + 1 < src.length ? src[i + 1] : "";
    if (IDENT_START_RE.test(ch) || (ch === "#" && IDENT_START_RE.test(next))) {
      let cur = i + 1;
      while (cur < src.length && IDENT_PART_RE.test(src[cur])) cur += 1;
      const tok = { type: "ident", value: src.slice(i, cur), line, depth };
      tokens.push(tok);
      return { index: cur, depth, lastSig: tok };
    }
    if (/[0-9]/.test(ch)) {
      let cur = i + 1;
      while (cur < src.length && /[0-9a-fA-FxXoObBn_.]/.test(src[cur])) cur += 1;
      const tok = { type: "num", value: "0", line, depth };
      tokens.push(tok);
      return { index: cur, depth, lastSig: tok };
    }
    if (ch === "=" && next === ">") {
      const tok = { type: "punct", value: "=>", line, depth };
      tokens.push(tok);
      return { index: i + 2, depth, lastSig: tok };
    }
    const tokDepth = depth;
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    const tok = { type: "punct", value: ch, line, depth: tokDepth };
    tokens.push(tok);
    return { index: i + 1, depth, lastSig: tok };
  }
}
