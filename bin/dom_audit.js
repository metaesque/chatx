#!/usr/bin/env node
/** Zero-CWD DomCanary structural golden audit CLI for make -C gemx dom-audit. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DomCanary } from "../lib/javascript/mxy/chatx/dom/DomCanary.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_GOLDENS_PATH = path.join(PROJECT_ROOT, "data", "dom_canary_goldens.json");

/** Parses CLI flags for dom_audit.js without relying on process.cwd(). */
export function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    goldensPath: DEFAULT_GOLDENS_PATH,
    htmlPath: null,
    allSurfaces: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--all-surfaces") opts.allSurfaces = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--goldens" && argv[i + 1]) opts.goldensPath = path.resolve(argv[++i]);
    else if (arg === "--html" && argv[i + 1]) opts.htmlPath = path.resolve(argv[++i]);
  }
  return opts;
}

/** Runs DomCanary audit against tracked goldens or a live HTML capture file. */
export function runDomAudit(opts = {}) {
  const goldensPath = opts.goldensPath || DEFAULT_GOLDENS_PATH;
  const goldens = JSON.parse(fs.readFileSync(goldensPath, "utf8"));
  const extraContracts = {};
  if (opts.allSurfaces && goldens?.surfaces && typeof goldens.surfaces === "object") {
    for (const [id, spec] of Object.entries(goldens.surfaces)) {
      if (!DomCanary.DEFAULT_CONTRACTS[id] && spec && typeof spec === "object") {
        extraContracts[id] = { id, ...spec };
      }
    }
  }
  const canary = new DomCanary({ contracts: extraContracts });
  if (opts.htmlPath) {
    const rawHtml = fs.readFileSync(opts.htmlPath, "utf8");
    return canary.auditHtml(rawHtml, goldens);
  }
  return canary.auditGoldenBundle(goldens);
}

/** Formats a concise human-readable summary of a DomCanary audit report. */
export function formatReport(report) {
  const lines = [
    "[dom-audit " + (report.ok ? "OK" : "DRIFT") + "] " +
      (report.checkedCount - report.failedCount) + "/" + report.checkedCount +
      " Gemini DOM contracts verified",
  ];
  for (const item of report.results || []) {
    const detail = item.ok
      ? item.primarySelector
      : item.status + " (fallback=" + (item.fallbackMatched || "none") + ")";
    lines.push("  [" + item.status + "] " + item.id + ": " + detail);
  }
  return lines.join("\n") + "\n";
}

/** Executes the dom_audit CLI and returns POSIX exit code 0 or 1. */
export function main(argv = process.argv.slice(2), io = { out: process.stdout, err: process.stderr }) {
  const opts = parseArgs(argv);
  if (opts.help) {
    io.out.write(
      "Usage: node chatx/bin/dom_audit.js [--goldens path] [--html snapshot.html] [--all-surfaces] [--json]\n"
    );
    return 0;
  }
  const report = runDomAudit(opts);
  if (opts.json) {
    io.out.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    io.out.write(formatReport(report));
  }
  return report.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
