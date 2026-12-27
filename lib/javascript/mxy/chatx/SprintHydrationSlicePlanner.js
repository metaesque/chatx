/**
 * Plans >60 KB AST #Symbol slices, *TestHarness* / *Fixture* sibling packs,
 * all-NEW batch.prompt source hydration, and unconditional dotfile/manifest pins.
 */

import { BinaryMediaSpecHydrator } from "./BinaryMediaSpecHydrator.js";
import { KvCacheLedger } from "./KvCacheLedger.js";
import { SprintPlanReducer } from "../core/sprint/SprintPlanReducer.js";

const CODE_SLICE_EXT_RE = /\.(?:py|js|mjs|cjs)$/i;
const SOURCE_REF_EXT_RE = /\.(?:py|js|mjs|cjs|ts|tsx|jsx|css|html|sh)$/i;
const HARNESS_OR_FIXTURE_RE = /(?:testharness|fixture)/i;
const ROOT_DOTFILE_RE = /^\.[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PROJ_MANIFEST_RE = /^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,47}\/)?project\.json$/;
const PROMPT_STOP_CONSTS = new Set([
  "AST", "API", "CLI", "CSS", "CWD", "DOM", "DONE", "EOF", "EXEC", "FAIL",
  "FILE", "GET", "HIGH", "HTML", "HTTP", "JSON", "LOW", "MED", "MEM", "NEW",
  "NONE", "PASS", "PATCH", "POST", "PROBE", "READ", "REM", "RFQ", "SPRINT",
  "SPRINT_UPDATE", "TODO", "URL", "UTF", "XHIGH", "YOLO",
]);
const SKIP_BASENAME_REFS = new Set([
  "__init__.py", "index.js", "AGENTS.md", "README.md", "CHANGELOG.md",
  "INTERFACE.md", "INVENTORY.md", "DESIGN.md", "DECISIONS.md",
]);
const BOILERPLATE_SECTION_RE =
  /\n###\s+(?:COMPACT\s+\d+-LINE|PRE-BATCH\s+MECHANICAL\s+CONTRACT|PRE-EMIT\s+MECHANICAL\s+GATE|MANDATORY\s+EMISSION)\b/i;

const JS_CALL_TITLE_RE = /\b(test|describe)\s*\(\s*(['"])([^'"\n]{1,160})\2/g;
const PROMPT_WORKSPACE_PATH_RE =
  /(?<![A-Za-z0-9_./:-])(?:\.\/)?([A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*\/[A-Za-z0-9_.-]*\.[A-Za-z0-9_]{1,16})(?![A-Za-z0-9_/-]|\.[A-Za-z0-9_])/g;

/** Plans monolith #Symbol slices, test harnesses, all-NEW refs, and config pins. */
export class SprintHydrationSlicePlanner {
  /** Byte threshold (60 KB) above which prompt-targeted files use #Symbol slices. */
  static MONOLITH_SLICE_BYTES = 60 * 1024;

  /** Maximum #Symbol slice specs requested per batch across >60 KB targets. */
  static MAX_MONOLITH_SLICE_SPECS = 24;

  /** Line threshold (750L) above which code files hydrate via #__imports__ + #Symbol slices. */
  static MONOLITH_MIN_LINES = 750;

  /** Cumulative UTF-8 byte cap (24 KB) for matched monolith #Symbol slices alongside #__imports__. */
  static MAX_MONOLITH_SLICE_BYTES = 24 * 1024;

  /** Cumulative UTF-8 byte cap (40 KB) for read-only workspace paths auto-attached from batch.prompt. */
  static MAX_READONLY_INPUT_BYTES = 40 * 1024;

  /** Returns true when relPath is a safe root dotfile (.gitignore) or project.json. */
  static isUnconditionalConfigPath(relPath = "") {
    const raw = String(relPath || "").trim();
    if (!raw || raw.startsWith("/") || raw.startsWith("~") || /[\\:]/.test(raw)) return false;
    const clean = SprintPlanReducer.normalizeRelPath(raw);
    if (!clean || clean.split("/").includes("..")) return false;
    if (clean !== ".git" && ROOT_DOTFILE_RE.test(clean)) return true;
    return PROJ_MANIFEST_RE.test(clean);
  }

  /** Returns true when relPath is a Test* source path or resides under /tests/. */
  static isTestFilePath(relPath = "") {
    const clean = SprintPlanReducer.normalizeRelPath(String(relPath || ""));
    if (!clean) return false;
    const leaf = clean.split("/").pop() || "";
    return /\/tests\//.test(`/${clean}`) || /^Test[A-Za-z0-9_$]/.test(leaf);
  }

  static _isDownstreamCommonCopy(relPath = "") {
    const low = String(relPath || "").toLowerCase();
    return low.includes("/lib/javascript/mxy/core/") && !low.startsWith("core/");
  }

  static _stripPromptBoilerplate(promptText = "") {
    const raw = String(promptText || "");
    const m = BOILERPLATE_SECTION_RE.exec(raw);
    return m ? raw.slice(0, m.index) : raw;
  }

  /** Indexes AST-level class, method, constant, JS test/describe, and __imports__ symbols from code. */
  static extractAstSymbolsFromSource(relPath = "", sourceText = "") {
    const clean = SprintPlanReducer.normalizeRelPath(String(relPath || ""));
    const src = String(sourceText || "").replace(/\r\n?/g, "\n");
    if (!clean || !src.trim() || !CODE_SLICE_EXT_RE.test(clean)) return [];
    const syms = [], seen = new Set();
    const add = (s) => {
      if (s && !seen.has(s)) { seen.add(s); syms.push(s); }
    };
    if (clean.toLowerCase().endsWith(".py")) {
      if (/^(?:import\s+\S|from\s+\S+\s+import\s+)/m.test(src)) add("__imports__");
      let curCls = null, clsIndent = 0;
      for (const ln of src.split("\n")) {
        if (!ln.trim() || ln.trimStart().startsWith("#")) continue;
        const ind = ln.length - ln.trimStart().length;
        if (curCls && ind <= clsIndent && !ln.trimStart().startsWith("@")) curCls = null;
        const mCls = ln.match(/^([ \t]*)class\s+([A-Za-z_]\w*)\b/);
        if (mCls && mCls[1].length === 0) {
          curCls = mCls[2]; clsIndent = 0; add(curCls); continue;
        }
        const mDef = ln.match(/^([ \t]*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
        if (mDef) {
          if (mDef[1].length === 0) add(mDef[2]);
          else if (curCls && mDef[1].length === clsIndent + 4) add(`${curCls}.${mDef[2]}`);
          continue;
        }
        const mAttr = ln.match(/^([ \t]*)([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?=/);
        if (mAttr) {
          if (mAttr[1].length === 0) add(mAttr[2]);
          else if (curCls && mAttr[1].length === clsIndent + 4) add(`${curCls}.${mAttr[2]}`);
        }
      }
      return syms;
    }
    if (/^[ \t]*import\s+/m.test(src)) add("__imports__");
    let curCls = null;
    for (const ln of src.split("\n")) {
      const mCls = ln.match(/^[ \t]*(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)\b/);
      if (mCls) { curCls = mCls[1]; add(curCls); continue; }
      if (/^\}/.test(ln)) { curCls = null; continue; }
      const mCall = !curCls ? ln.match(/^[ \t]*(test|describe)\s*\(\s*(['"])([^'"\n]{1,160})\2/) : null;
      if (mCall && mCall[3].trim()) { add(`${mCall[1]}('${mCall[3].trim()}')`); continue; }
      const mTopFn = ln.match(/^[ \t]*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/);
      if (mTopFn && !curCls) { add(mTopFn[1]); continue; }
      const mTopConst = ln.match(/^[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/);
      if (mTopConst && !curCls) { add(mTopConst[1]); continue; }
      if (curCls) {
        const mField = ln.match(/^[ \t]{2,4}(?:static\s+)?([A-Za-z_$][\w$]*)\s*=/);
        if (mField) { add(`${curCls}.${mField[1]}`); continue; }
        const mMeth = ln.match(/^[ \t]{2,4}(?:static\s+)?(?:async\s+)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*\(/);
        if (mMeth && !["if", "for", "while", "switch", "catch", "return", "constructor"].includes(mMeth[1])) {
          add(`${curCls}.${mMeth[1]}`);
        }
      }
    }
    return syms;
  }

  static _matchPromptSymbolsForFile(rel, syms, primaryPrompt, secondaryPrompt) {
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const classParents = new Set(syms.filter((s) => s.includes(".")).map((s) => s.split(".", 1)[0]));
    const matched = [];
    const normCallKey = (s) => String(s || "").trim().replace(/^(test|describe)\s*\(\s*["']([^"'\n]+)["']\s*\)$/i, (_, k, t) => `${k.toLowerCase()}('${t.trim().toLowerCase()}')`);
    const callKeys = new Set();
    for (const txt of [primaryPrompt, secondaryPrompt]) {
      for (const m of String(txt || "").matchAll(JS_CALL_TITLE_RE)) {
        if (m[3].trim()) callKeys.add(`${m[1].toLowerCase()}('${m[3].trim().toLowerCase()}')`);
      }
    }
    const scanText = (haystack) => {
      if (!haystack) return;
      for (const sym of syms) {
        if (sym === "__imports__" || classParents.has(sym) || matched.includes(sym)) continue;
        if (/^(?:test|describe)\(/i.test(sym)) {
          if (callKeys.has(normCallKey(sym))) matched.push(sym);
          continue;
        }
        const member = sym.includes(".") ? sym.split(".").pop() : sym;
        if (haystack.includes(sym)) { matched.push(sym); continue; }
        if (member && member.length >= 2 && /^[A-Za-z_$][\w$]*$/.test(member)) {
          if (member.length >= 3 || /^[A-Z][A-Z0-9_$]+$/.test(member)) {
            if (new RegExp(`\\b${escapeRe(member)}\\b`).test(haystack)) matched.push(sym);
          }
        }
      }
    };
    scanText(primaryPrompt);
    scanText(secondaryPrompt);
    if (syms.length === 0) {
      const combined = `${primaryPrompt}\n${secondaryPrompt}`;
      const stem = (rel.split("/").pop() || "").replace(/\.[^.]+$/, "");
      const isClassStem = /^[A-Z][A-Za-z0-9$]*$/.test(stem);
      const isJs = /\.(?:js|mjs|cjs)$/i.test(rel);
      const pushCand = (cand) => { if (cand && !matched.includes(cand)) matched.push(cand); };
      if (isJs) {
        for (const m of String(primaryPrompt || "").matchAll(JS_CALL_TITLE_RE)) {
          if (m[3].trim()) pushCand(`${m[1]}('${m[3].trim()}')`);
        }
      }
      for (const m of combined.matchAll(new RegExp(`${escapeRe(rel)}#([A-Za-z_$][\\w$.]*)`, "g"))) pushCand(m[1]);
      if (stem.length >= 3) {
        for (const m of combined.matchAll(new RegExp(`\\b${escapeRe(stem)}\\.([A-Za-z_$][\\w$]*)\\b`, "g"))) {
          pushCand(`${stem}.${m[1]}`);
        }
      }
      if (isClassStem && primaryPrompt) {
        for (const m of primaryPrompt.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) {
          if (!PROMPT_STOP_CONSTS.has(m[1])) pushCand(`${stem}.${m[1]}`);
        }
        for (const m of primaryPrompt.matchAll(/\b(_[A-Za-z][\w$]{2,}|[a-z]+(?:[A-Z][\w$]*)+|[a-z][a-z0-9_]{2,}(?=\s*\())\b/g)) {
          if (m[1] !== stem) pushCand(`${stem}.${m[1]}`);
        }
      } else if (!isClassStem && primaryPrompt) {
        for (const m of primaryPrompt.matchAll(/\b([a-z][A-Za-z0-9_]{3,})(?=\s*\()/g)) pushCand(m[1]);
      }
    }
    return matched;
  }

  static _estimateLocalSymbolBytes(rel, sym, rawSrc = "") {
    if (!rawSrc || sym === "__imports__") return 0;
    const src = String(rawSrc).replace(/\r\n?/g, "\n");
    const lines = src.split("\n");
    const member = sym.includes(".") ? sym.split(".").pop() : sym;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const startRe = /^(?:test|describe)\(/i.test(sym)
      ? new RegExp(`^[ \\t]*${esc(sym.split("(", 1)[0])}\\s*\\(\\s*['"]${esc(sym.slice(sym.indexOf("(") + 2, -2))}['"]`)
      : rel.toLowerCase().endsWith(".py")
        ? new RegExp(`^[ \\t]*(?:async\\s+)?def\\s+${esc(member)}\\s*\\(|^[ \\t]*${esc(member)}\\s*(?::[^=]+)?=`)
        : new RegExp(`^[ \\t]*(?:export\\s+)?(?:static\\s+)?(?:async\\s+)?(?:function\\s*\*?\\s*|const\\s+|let\\s+|var\\s+)?${esc(member)}\\s*(?:\\(|=)`);
    const idx = lines.findIndex((ln) => startRe.test(ln));
    if (idx < 0) return 0;
    const baseInd = lines[idx].length - lines[idx].trimStart().length;
    let end = idx + 1;
    while (end < lines.length) {
      const ln = lines[end];
      if (ln.trim()) {
        const ind = ln.length - ln.trimStart().length;
        if (rel.toLowerCase().endsWith(".py")) {
          if (ind <= baseInd && !ln.trimStart().startsWith("#")) break;
        } else if (ind <= baseInd && /^\}/.test(ln.trimStart())) { end += 1; break; }
      }
      end += 1;
    }
    return Buffer.byteLength(lines.slice(idx, end).join("\n"), "utf8");
  }

  /** Selects #__imports__ plus up to 24 KB of prompt-named #Symbol slice specs. */
  static selectMonolithSliceSpecs(
    oversizedRels = [],
    {
      batch = null,
      promptText = "",
      preflightFiles = [],
      preflightData = null,
      existingFileSpecs = [],
      sourceByRel = null,
      maxSpecs = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_SPECS,
      maxSliceBytes = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_BYTES,
    } = {}
  ) {
    if (!Array.isArray(oversizedRels) || oversizedRels.length === 0) return [];
    const pfByLow = new Map();
    for (const pf of Array.isArray(preflightFiles) ? preflightFiles : []) {
      const clean = SprintPlanReducer.normalizeRelPath(String(pf?.rel_path || "")).toLowerCase();
      if (clean) pfByLow.set(clean, pf);
    }
    const existingKeys = new Set();
    for (const spec of Array.isArray(existingFileSpecs) ? existingFileSpecs : []) {
      if (!spec) continue;
      if (!spec.packed) {
        const p = KvCacheLedger.parseSliceSpec(spec);
        const k = p.isSlice && p.sliceKey ? p.sliceKey : p.relPath;
        if (k) existingKeys.add(k.toLowerCase());
      }
      for (const mf of Array.isArray(spec.manifest_files) ? spec.manifest_files : []) {
        const mp = KvCacheLedger.parseSliceSpec(mf);
        const mk = mp.isSlice && mp.sliceKey ? mp.sliceKey : mp.relPath;
        if (mk) existingKeys.add(mk.toLowerCase());
      }
    }
    const sliceBytesByKey = new Map();
    for (const sl of Array.isArray(preflightData?.monolith_slices) ? preflightData.monolith_slices : []) {
      const sp = String(sl?.spec || "").trim().toLowerCase();
      if (sp) sliceBytesByKey.set(sp, Math.max(0, Number(sl.bytes) || 0));
    }
    const capBytes = Number.isFinite(Number(maxSliceBytes)) && Number(maxSliceBytes) >= 0 ? Number(maxSliceBytes) : SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_BYTES;
    const titleStr = String(batch?.title || batch?.name || "").trim();
    const rawBatchPrompt = String(batch?.prompt || "");
    const primaryPrompt = titleStr ? `${titleStr}\n${rawBatchPrompt}` : rawBatchPrompt;
    const secondaryPrompt = SprintHydrationSlicePlanner._stripPromptBoilerplate(promptText);
    const out = [], seen = new Set();
    let usedSliceBytes = 0;
    const addSpec = (rel, sym, estBytes = 0) => {
      const cleanSym = String(sym || "").trim();
      const key = `${rel.toLowerCase()}#${cleanSym.toLowerCase()}`;
      if (!cleanSym || seen.has(key) || existingKeys.has(key) || out.length >= maxSpecs) return false;
      const isImp = cleanSym === "__imports__";
      if (!isImp && estBytes > 0 && usedSliceBytes + estBytes > capBytes) return false;
      seen.add(key);
      if (!isImp && estBytes > 0) usedSliceBytes += estBytes;
      out.push(`${rel}#${cleanSym}`);
      return true;
    };
    const serverCoveredRels = new Set();
    const oversizedLow = new Set(oversizedRels.map((r) => SprintPlanReducer.normalizeRelPath(String(r || "")).toLowerCase()).filter(Boolean));
    for (const rawSpec of Array.isArray(preflightData?.monolith_slice_specs) ? preflightData.monolith_slice_specs : []) {
      const str = String(rawSpec || "").trim();
      const hashIdx = str.indexOf("#");
      if (hashIdx <= 0) continue;
      const rel = SprintPlanReducer.normalizeRelPath(str.slice(0, hashIdx)), sym = str.slice(hashIdx + 1).trim();
      if (!rel || !sym || !oversizedLow.has(rel.toLowerCase())) continue;
      serverCoveredRels.add(rel.toLowerCase());
      addSpec(rel, sym, sliceBytesByKey.get(`${rel.toLowerCase()}#${sym.toLowerCase()}`) || 0);
    }
    for (const rawRel of oversizedRels) {
      if (out.length >= maxSpecs) break;
      const rel = SprintPlanReducer.normalizeRelPath(String(rawRel || ""));
      if (!rel || BinaryMediaSpecHydrator.isBinaryMediaPath(rel) || serverCoveredRels.has(rel.toLowerCase())) continue;
      const pf = pfByLow.get(rel.toLowerCase());
      let syms = Array.isArray(pf?.patchable_symbols) ? pf.patchable_symbols.map(String) : [];
      const rawSrc = sourceByRel ? (sourceByRel instanceof Map ? sourceByRel.get(rel) || sourceByRel.get(rel.toLowerCase()) : sourceByRel[rel]) : "";
      if (syms.length === 0 && rawSrc) syms = SprintHydrationSlicePlanner.extractAstSymbolsFromSource(rel, rawSrc);
      const matched = SprintHydrationSlicePlanner._matchPromptSymbolsForFile(rel, syms, primaryPrompt, secondaryPrompt);
      const isMono = Number(pf?.lines) >= SprintHydrationSlicePlanner.MONOLITH_MIN_LINES || pf?.oo_tier === "legacy_monolith";
      if (CODE_SLICE_EXT_RE.test(rel) && (isMono || syms.includes("__imports__") || matched.length > 0)) {
        addSpec(rel, "__imports__", 0);
      }
      for (const sym of matched) {
        const est = sliceBytesByKey.get(`${rel.toLowerCase()}#${sym.toLowerCase()}`) || SprintHydrationSlicePlanner._estimateLocalSymbolBytes(rel, sym, rawSrc);
        addSpec(rel, sym, est);
      }
    }
    return out;
  }

  /** Returns true when a >=750L monolith or >60 KB prompt-targeted code file prefers #Symbol slices. */
  static shouldPreferSliceHydration(relPath = "", sizeBytes = 0, { lines = 0, batch = null, promptText = "", preflightFiles = [] } = {}) {
    const clean = SprintPlanReducer.normalizeRelPath(String(relPath || ""));
    if (!clean || !CODE_SLICE_EXT_RE.test(clean) || BinaryMediaSpecHydrator.isBinaryMediaPath(clean)) return false;
    const pf = (Array.isArray(preflightFiles) ? preflightFiles : []).find(
      (f) => SprintPlanReducer.normalizeRelPath(String(f?.rel_path || "")).toLowerCase() === clean.toLowerCase()
    );
    const effLines = Math.max(Number(lines) || 0, Number(pf?.lines) || 0);
    if (effLines >= SprintHydrationSlicePlanner.MONOLITH_MIN_LINES || pf?.oo_tier === "legacy_monolith") return true;
    if (!(Number(sizeBytes) > SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES)) return false;
    const specs = SprintHydrationSlicePlanner.selectMonolithSliceSpecs([clean], {
      batch, promptText, preflightFiles, existingFileSpecs: [],
    });
    return specs.some((sp) => !sp.toLowerCase().endsWith("#__imports__"));
  }

  /** Collects active full-file workspace paths from KV ledger and staged specs for preflight. */
  static collectActiveKvPaths(ledger = null, existingFileSpecs = []) {
    const seen = new Set(), out = [];
    const addRel = (raw) => {
      const p = KvCacheLedger.parseSliceSpec(raw);
      if (!p.relPath || p.isSlice) return;
      const low = p.relPath.toLowerCase();
      if (!seen.has(low)) { seen.add(low); out.push(p.relPath); }
    };
    for (const sp of Array.isArray(existingFileSpecs) ? existingFileSpecs : []) {
      if (!sp) continue;
      if (!sp.packed) addRel(sp);
      for (const mf of Array.isArray(sp.manifest_files) ? sp.manifest_files : []) addRel(mf);
    }
    if (ledger && typeof ledger === "object") {
      const visit = (kf) => {
        if (!kf || kf.compacted || kf.status === "EVICTED") return;
        if (!kf.isSlice && !kf.is_slice) addRel(kf);
        for (const cf of Array.isArray(kf.constituentFiles) ? kf.constituentFiles : []) visit(cf);
      };
      for (const kf of Array.isArray(ledger.kvFiles) ? ledger.kvFiles : []) visit(kf);
      for (const rel of Object.keys(ledger.activeBaseHashes || {})) addRel(rel);
    }
    return out;
  }

  /** Plans monolith #Symbol slice specs across >=750L and >60 KB targets with server preference. */
  static planMonolithSliceSpecs(batch = null, {
    rawSearchPrompt = "",
    preflightFiles = [],
    preflightData = null,
    existingOnDiskLow = new Set(),
    bytesByLow = new Map(),
    linesByLow = new Map(),
    canonicalByLow = new Map(),
    attachedLow = new Set(),
    existingFileSpecs = [],
    targetProjects = [],
    sliceThresholdBytes = SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES,
    maxSliceBytes = SprintHydrationSlicePlanner.MAX_MONOLITH_SLICE_BYTES,
  } = {}) {
    const oversized = [], seenOv = new Set();
    const promptRefs = SprintHydrationSlicePlanner.collectAllNewPromptReferencedFiles(batch, {
      existingOnDiskLow, canonicalByLow, preflightFiles, targetProjects,
    });
    const serverMonoLow = new Set();
    for (const sp of Array.isArray(preflightData?.monolith_slice_specs) ? preflightData.monolith_slice_specs : []) {
      const rel = SprintPlanReducer.normalizeRelPath(String(sp || "").split("#", 1)[0]).toLowerCase();
      if (rel) serverMonoLow.add(rel);
    }
    for (const rawRel of [...(batch?.expected_files || []), ...promptRefs]) {
      const clean = SprintPlanReducer.normalizeRelPath(String(rawRel || "")), low = clean.toLowerCase();
      if (!clean || seenOv.has(low) || attachedLow.has(low) || BinaryMediaSpecHydrator.isBinaryMediaPath(clean)) continue;
      const pf = (Array.isArray(preflightFiles) ? preflightFiles : []).find(
        (f) => SprintPlanReducer.normalizeRelPath(String(f?.rel_path || "")).toLowerCase() === low
      );
      const effLines = Math.max(Number(linesByLow.get(low)) || 0, Number(pf?.lines) || 0);
      const isMono = effLines >= SprintHydrationSlicePlanner.MONOLITH_MIN_LINES || pf?.oo_tier === "legacy_monolith" || serverMonoLow.has(low);
      const isBig = (bytesByLow.get(low) || 0) > sliceThresholdBytes;
      if ((isMono || isBig) && (existingOnDiskLow.has(low) || serverMonoLow.has(low) || pf?.exists)) {
        seenOv.add(low);
        oversized.push(canonicalByLow.get(low) || clean);
      }
    }
    return SprintHydrationSlicePlanner.selectMonolithSliceSpecs(oversized, {
      batch, promptText: rawSearchPrompt, preflightFiles, preflightData, existingFileSpecs, maxSliceBytes,
    });
  }

  /** Collects up to 40 KB of existing read-only workspace paths named in batch.prompt. */
  static collectReadOnlyPromptFiles(batch = null, {
    preflightData = null,
    existingOnDiskLow = new Set(),
    bytesByLow = new Map(),
    canonicalByLow = new Map(),
    attachedLow = new Set(),
    maxBytes = SprintHydrationSlicePlanner.MAX_READONLY_INPUT_BYTES,
  } = {}) {
    if (!batch || typeof batch !== "object") return [];
    const cap = Number.isFinite(Number(maxBytes)) && Number(maxBytes) >= 0 ? Number(maxBytes) : SprintHydrationSlicePlanner.MAX_READONLY_INPUT_BYTES;
    const expectedLow = new Set((batch.expected_files || []).map((p) => SprintPlanReducer.normalizeRelPath(String(p || "")).toLowerCase()).filter(Boolean));
    const serverBytes = new Map();
    for (const ent of Array.isArray(preflightData?.readonly_input_entries) ? preflightData.readonly_input_entries : []) {
      const r = SprintPlanReducer.normalizeRelPath(String(ent?.rel_path || "")).toLowerCase();
      if (r) serverBytes.set(r, Math.max(0, Number(ent.bytes) || 0));
    }
    const ordered = [], seen = new Set();
    let usedBytes = 0;
    const tryAdd = (rawRel, verifiedOnDisk = false) => {
      const clean = SprintPlanReducer.normalizeRelPath(String(rawRel || "")), low = clean.toLowerCase();
      if (!clean || seen.has(low) || expectedLow.has(low) || attachedLow.has(low)) return;
      if (!SprintPlanReducer.isSafeRelPath(clean) || SprintPlanReducer.isAlwaysGatedPath(clean)) return;
      if (SprintHydrationSlicePlanner._isDownstreamCommonCopy(clean) || BinaryMediaSpecHydrator.isBinaryMediaPath(clean)) return;
      if (!verifiedOnDisk && !existingOnDiskLow.has(low)) return;
      const sz = serverBytes.has(low) ? serverBytes.get(low) : (bytesByLow.get(low) || 0);
      if (cap > 0 && sz > 0 && usedBytes + sz > cap) return;
      seen.add(low);
      if (sz > 0) usedBytes += sz;
      ordered.push(canonicalByLow.get(low) || clean);
    };
    for (const srvRel of Array.isArray(preflightData?.readonly_input_files) ? preflightData.readonly_input_files : []) {
      tryAdd(srvRel, true);
    }
    const text = String(batch.prompt || "");
    for (const m of text.matchAll(PROMPT_WORKSPACE_PATH_RE)) tryAdd(m[1], false);
    return ordered;
  }

  /** Collects existing workspace source files referenced verbatim when all expected_files are NEW. */
  static collectAllNewPromptReferencedFiles(
    batch = null,
    { existingOnDiskLow = new Set(), canonicalByLow = new Map(), preflightFiles = [], targetProjects = [] } = {}
  ) {
    const expected = Array.isArray(batch?.expected_files) ? batch.expected_files : [];
    const prompt = String(batch?.prompt || "").trim();
    if (expected.length === 0 || !prompt || existingOnDiskLow.size === 0) return [];
    const pfExistsLow = new Map();
    for (const pf of Array.isArray(preflightFiles) ? preflightFiles : []) {
      const c = SprintPlanReducer.normalizeRelPath(String(pf?.rel_path || "")).toLowerCase();
      if (c && typeof pf?.exists === "boolean") pfExistsLow.set(c, pf.exists);
    }
    const allNew = expected.every((raw) => {
      const clean = SprintPlanReducer.normalizeRelPath(String(raw || "")), low = clean.toLowerCase();
      if (!clean) return true;
      return pfExistsLow.has(low) ? pfExistsLow.get(low) === false : !existingOnDiskLow.has(low);
    });
    if (!allNew) return [];

    const expLowSet = new Set(expected.map((p) => SprintPlanReducer.normalizeRelPath(String(p || "")).toLowerCase()));
    const projScopes = new Set((targetProjects || []).map((p) => String(p || "").trim().toLowerCase()).filter(Boolean));
    for (const raw of expected) {
      const head = SprintPlanReducer.normalizeRelPath(String(raw || "")).split("/")[0]?.toLowerCase();
      if (head && !head.includes(".")) projScopes.add(head);
    }
    const found = [], seenLow = new Set(), byBasename = new Map();
    const addFound = (low) => {
      const canon = canonicalByLow.get(low) || low;
      if (!low || seenLow.has(low) || expLowSet.has(low) || SprintHydrationSlicePlanner._isDownstreamCommonCopy(canon)) return;
      seenLow.add(low);
      found.push(canon);
    };
    for (const low of existingOnDiskLow) {
      const canon = canonicalByLow.get(low) || low;
      if (SprintHydrationSlicePlanner._isDownstreamCommonCopy(canon)) continue;
      if (prompt.includes(canon)) addFound(low);
      const leaf = canon.split("/").pop() || "";
      if (SOURCE_REF_EXT_RE.test(leaf) && !SKIP_BASENAME_REFS.has(leaf)) {
        if (!byBasename.has(leaf)) byBasename.set(leaf, []);
        byBasename.get(leaf).push(low);
      }
    }
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const [leaf, lows] of byBasename.entries()) {
      if (!new RegExp(`(?<![A-Za-z0-9_./-])${escapeRe(leaf)}(?![A-Za-z0-9_.-])`).test(prompt)) continue;
      if (lows.some((l) => seenLow.has(l))) continue;
      const scoped = projScopes.size > 0 ? lows.filter((l) => projScopes.has(l.split("/")[0])) : lows;
      const pick = scoped.length === 1 ? scoped[0] : (lows.length === 1 ? lows[0] : null);
      if (pick) addFound(pick);
    }
    return found;
  }

  static _extractHydratedTestSources(fileSpecs = []) {
    const out = [];
    const addIfTest = (rel, body) => {
      const clean = SprintPlanReducer.normalizeRelPath(String(rel || "").split("#", 1)[0]);
      if (clean && body && SprintHydrationSlicePlanner.isTestFilePath(clean)) out.push({ relPath: clean, content: body });
    };
    const packBannerRe = /^={20,}\nFILE:\s+([^\s(]+)[^\n]*\n={20,}\n/gm;
    const sliceBannerRe = /^####\s+`?([^\s(#`]+)(?:#[^\s(`]+)?`?[^\n]*\n`{4,5}[A-Za-z0-9_-]*\n([\s\S]*?)^`{4,5}[ \t]*$/gm;
    for (const spec of Array.isArray(fileSpecs) ? fileSpecs : []) {
      if (!spec || typeof spec.content !== "string" || !spec.content) continue;
      if (!spec.packed && (spec.rel_path || spec.requested_spec)) {
        addIfTest(spec.rel_path || spec.requested_spec, spec.content);
        continue;
      }
      const text = spec.content, matches = Array.from(text.matchAll(packBannerRe));
      for (let i = 0; i < matches.length; i += 1) {
        const start = matches[i].index + matches[i][0].length;
        const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
        addIfTest(matches[i][1], text.slice(start, end));
      }
      for (const sm of text.matchAll(sliceBannerRe)) addIfTest(sm[1], sm[2]);
    }
    return out;
  }

  static _joinPosixRelative(baseDir = "", relSpec = "") {
    const stack = String(baseDir || "").split("/").filter(Boolean);
    for (const seg of String(relSpec || "").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") { if (stack.length === 0) return ""; stack.pop(); }
      else stack.push(seg);
    }
    return stack.join("/");
  }

  static _resolveTestImportCandidates(testRelPath = "", content = "") {
    const dir = testRelPath.includes("/") ? testRelPath.slice(0, testRelPath.lastIndexOf("/")) : "";
    const proj = testRelPath.split("/")[0] || "", cands = [];
    if (testRelPath.toLowerCase().endsWith(".py")) {
      for (const m of content.matchAll(/^[ \t]*from[ \t]+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)[ \t]+import[ \t]+\(?([^#\n)]+)\)?/gm)) {
        const mod = m[1].trim();
        const names = m[2].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
        if (mod.startsWith(".")) {
          const dots = (mod.match(/^\.+/) || [""])[0].length;
          const tail = mod.slice(dots).replace(/\./g, "/"), up = "../".repeat(Math.max(0, dots - 1));
          const base = SprintHydrationSlicePlanner._joinPosixRelative(dir, `${up}${tail}`);
          if (base) cands.push(`${base}.py`);
          for (const nm of names) {
            const sub = SprintHydrationSlicePlanner._joinPosixRelative(dir, `${up}${tail ? `${tail}/` : ""}${nm}`);
            if (sub) cands.push(`${sub}.py`);
          }
        } else if (mod.startsWith("mxy.")) {
          const relMod = mod.replace(/\./g, "/");
          for (const subRoot of ["tests/python", "lib/python"]) {
            cands.push(`${proj}/${subRoot}/${relMod}.py`);
            for (const nm of names) cands.push(`${proj}/${subRoot}/${relMod}/${nm}.py`);
          }
        } else {
          const localBase = SprintHydrationSlicePlanner._joinPosixRelative(dir, mod.replace(/\./g, "/"));
          if (localBase) cands.push(`${localBase}.py`);
        }
      }
      for (const m of content.matchAll(/^[ \t]*import[ \t]+([A-Za-z0-9_., \t]+)/gm)) {
        for (const rawPart of m[1].split(",")) {
          const mod = rawPart.trim().split(/\s+as\s+/)[0].trim();
          if (mod.startsWith("mxy.")) {
            const relMod = mod.replace(/\./g, "/");
            cands.push(`${proj}/tests/python/${relMod}.py`, `${proj}/lib/python/${relMod}.py`);
          } else if (mod) {
            const localMod = SprintHydrationSlicePlanner._joinPosixRelative(dir, mod.replace(/\./g, "/"));
            if (localMod) cands.push(`${localMod}.py`);
          }
        }
      }
      return cands;
    }
    const specs = [];
    for (const m of content.matchAll(/\b(?:import|export)\s+[\s\S]*?\bfrom\s+["']([^"']+)["']/g)) specs.push(m[1]);
    for (const m of content.matchAll(/^[ \t]*import\s+["']([^"']+)["']/gm)) specs.push(m[1]);
    for (const m of content.matchAll(/\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1]);
    for (const sp of specs) {
      if (!sp.startsWith(".")) continue;
      const joined = SprintHydrationSlicePlanner._joinPosixRelative(dir, sp);
      if (!joined) continue;
      cands.push(joined);
      if (!/\.[A-Za-z0-9]+$/.test(joined)) cands.push(`${joined}.js`, `${joined}.mjs`, `${joined}.cjs`);
    }
    return cands;
  }

  /** Discovers unattached local *TestHarness* and *Fixture* modules imported by hydrated Test* specs. */
  static discoverImportedHarnessFiles({
    fileSpecs = [],
    existingOnDiskLow = new Set(),
    bytesByLow = new Map(),
    canonicalByLow = new Map(),
    attachedLow = new Set(),
    maxCounterpartBytes = SprintHydrationSlicePlanner.MONOLITH_SLICE_BYTES,
  } = {}) {
    if (existingOnDiskLow.size === 0) return [];
    const tests = SprintHydrationSlicePlanner._extractHydratedTestSources(fileSpecs);
    if (tests.length === 0) return [];
    const cap = Number.isFinite(Number(maxCounterpartBytes)) ? Number(maxCounterpartBytes) : 0;
    const out = [], seenLow = new Set();
    for (const { relPath, content } of tests) {
      for (const cand of SprintHydrationSlicePlanner._resolveTestImportCandidates(relPath, content)) {
        const clean = SprintPlanReducer.normalizeRelPath(cand), low = clean.toLowerCase();
        const leaf = clean.split("/").pop() || "";
        if (!clean || seenLow.has(low) || attachedLow.has(low) || !HARNESS_OR_FIXTURE_RE.test(leaf)) continue;
        if (SprintHydrationSlicePlanner._isDownstreamCommonCopy(clean) || !existingOnDiskLow.has(low)) continue;
        if (cap > 0 && (bytesByLow.get(low) || 0) > cap) continue;
        seenLow.add(low);
        out.push(canonicalByLow.get(low) || clean);
      }
    }
    return out;
  }
}
