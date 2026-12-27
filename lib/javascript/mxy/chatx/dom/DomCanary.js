/** Declarative Gemini DOM selector contracts and golden drift detector. */

import { DomSkeletonNormalizer } from "./DomSkeletonNormalizer.js";

const DEFAULT_CONTRACTS = Object.freeze({
  turn_action_bar: Object.freeze({
    id: "turn_action_bar",
    primarySelector: "model-response message-actions",
    fallbackSelectors: Object.freeze([
      "message-actions",
      '[data-test-id="more-menu-button"]',
    ]),
    anchorSelector: "model-response",
    ancestorDepth: 3,
  }),
  cdk_more_menu: Object.freeze({
    id: "cdk_more_menu",
    primarySelector: '.cdk-overlay-container [id^="ng-menu-"]',
    fallbackSelectors: Object.freeze([
      '.cdk-overlay-container [role="menu"]',
      ".cdk-overlay-container .mat-mdc-menu-panel",
      ".cdk-overlay-container .cdk-menu",
    ]),
    anchorSelector: ".cdk-overlay-container",
    ancestorDepth: 3,
  }),
  thinking_drawer: Object.freeze({
    id: "thinking_drawer",
    primarySelector: "model-thoughts",
    fallbackSelectors: Object.freeze([
      ".thoughts-container",
      '[data-test-id*="thought"]',
      "thinking-panel",
    ]),
    anchorSelector: "model-response",
    ancestorDepth: 3,
  }),
  model_picker: Object.freeze({
    id: "model_picker",
    primarySelector: "bard-mode-switcher",
    fallbackSelectors: Object.freeze([
      '[data-test-id*="thinking-level"]',
      ".thinking-level-pill",
    ]),
    anchorSelector: "header",
    ancestorDepth: 3,
  }),
  composer: Object.freeze({
    id: "composer",
    primarySelector: 'rich-textarea div.ql-editor[contenteditable="true"]',
    fallbackSelectors: Object.freeze([
      'div.ql-editor[contenteditable="true"]',
      '[role="textbox"][contenteditable="true"]',
      ".ql-editor",
    ]),
    anchorSelector: "rich-textarea",
    ancestorDepth: 3,
  }),
});

/** Audits Gemini UI contracts against normalized golden HTML skeletons. */
export class DomCanary {
  static DEFAULT_CONTRACTS = DEFAULT_CONTRACTS;

  /** Initializes DomCanary with optional custom contracts and ancestor depth. */
  constructor(opts = {}) {
    this.contracts = { ...DEFAULT_CONTRACTS, ...(opts.contracts || {}) };
    this._explicitAncestorDepth =
      opts.ancestorDepth !== undefined && opts.ancestorDepth !== null
        ? Math.max(1, Number(opts.ancestorDepth))
        : null;
    this.ancestorDepth =
      this._explicitAncestorDepth ?? DomSkeletonNormalizer.DEFAULT_ANCESTOR_DEPTH;
  }

  /** Returns the ordered array of declared Gemini surface contract specs. */
  static getContracts(overrides = null) {
    const merged = overrides ? { ...DEFAULT_CONTRACTS, ...overrides } : DEFAULT_CONTRACTS;
    return Object.values(merged);
  }

  static _safeQuery(root, selector) {
    if (!root || !selector || typeof root.querySelector !== "function") return null;
    try {
      return root.querySelector(selector);
    } catch (_) {
      return null;
    }
  }

  static _resolveCaptureAnchor(doc, contract, matchedFallback) {
    if (matchedFallback) return matchedFallback;
    if (contract.anchorSelector) {
      const anchor = DomCanary._safeQuery(doc, contract.anchorSelector);
      if (anchor) return anchor;
    }
    return doc?.body || doc?.documentElement || doc?.children?.[0] || doc || null;
  }

  /** Audits one declarative surface contract against a DOM tree and golden. */
  auditSurface(doc, surfaceId, goldenSpec = null, opts = {}) {
    const base = this.contracts[surfaceId] || { id: surfaceId };
    const contract = {
      ...base,
      ...(goldenSpec || {}),
      id: surfaceId,
      fallbackSelectors: Array.isArray(goldenSpec?.fallbackSelectors)
        ? goldenSpec.fallbackSelectors
        : base.fallbackSelectors || [],
    };
    const depth = Math.max(
      1,
      Number(
        opts.ancestorDepth ??
          this._explicitAncestorDepth ??
          contract.ancestorDepth ??
          this.ancestorDepth
      )
    );
    const primaryNode = DomCanary._safeQuery(doc, contract.primarySelector);

    if (!primaryNode) {
      let fallbackSelector = null;
      let fallbackNode = null;
      for (const sel of contract.fallbackSelectors) {
        const hit = DomCanary._safeQuery(doc, sel);
        if (hit) {
          fallbackSelector = sel;
          fallbackNode = hit;
          break;
        }
      }
      const anchor = DomCanary._resolveCaptureAnchor(doc, contract, fallbackNode);
      const ancestorCapture = DomSkeletonNormalizer.captureAncestorHtml(anchor, {
        ancestors: depth,
      });
      return {
        id: surfaceId,
        ok: false,
        status: "PRIMARY_MISS",
        primarySelector: contract.primarySelector,
        fallbackMatched: fallbackSelector,
        skeleton: fallbackNode ? DomSkeletonNormalizer.serializeElement(fallbackNode) : "",
        goldenSkeleton: String(contract.goldenSkeleton || ""),
        drifted: true,
        ancestorCapture,
      };
    }

    const actualSkeleton = DomSkeletonNormalizer.serializeElement(primaryNode);
    const goldenSkeleton = String(contract.goldenSkeleton || "");
    const drifted = Boolean(goldenSkeleton) && actualSkeleton !== goldenSkeleton;
    return {
      id: surfaceId,
      ok: !drifted,
      status: drifted ? "SKELETON_DRIFT" : "OK",
      primarySelector: contract.primarySelector,
      fallbackMatched: null,
      skeleton: actualSkeleton,
      goldenSkeleton,
      drifted,
      ancestorCapture: drifted
        ? DomSkeletonNormalizer.captureAncestorHtml(primaryNode, { ancestors: depth })
        : null,
    };
  }

  /** Audits all configured contracts against a DOM document and goldens map. */
  auditDocument(doc, goldensMap = {}, opts = {}) {
    const surfaces = goldensMap?.surfaces || goldensMap || {};
    const ids = Array.isArray(opts.surfaceIds) && opts.surfaceIds.length > 0
      ? opts.surfaceIds
      : Object.keys(this.contracts);
    const results = ids.map((id) => this.auditSurface(doc, id, surfaces[id] || null, opts));
    const driftedIds = results.filter((r) => !r.ok).map((r) => r.id);
    return {
      ok: driftedIds.length === 0,
      checkedCount: results.length,
      failedCount: driftedIds.length,
      driftedIds,
      results,
    };
  }

  /** Audits a raw HTML string against all configured contracts and goldens. */
  auditHtml(rawHtml = "", goldensMap = {}, opts = {}) {
    const dom = DomSkeletonNormalizer.parseHtmlToDom(rawHtml);
    return this.auditDocument(dom, goldensMap, opts);
  }

  /** Audits every surface sampleHtml inside a tracked golden bundle JSON. */
  auditGoldenBundle(goldenBundle = {}, opts = {}) {
    const surfaces = goldenBundle?.surfaces || {};
    const ids = Object.keys(this.contracts);
    const results = ids.map((id) => {
      const spec = surfaces[id] || null;
      const dom = DomSkeletonNormalizer.parseHtmlToDom(spec?.sampleHtml || "");
      return this.auditSurface(dom, id, spec, opts);
    });
    const driftedIds = results.filter((r) => !r.ok).map((r) => r.id);
    return {
      ok: driftedIds.length === 0,
      checkedCount: results.length,
      failedCount: driftedIds.length,
      driftedIds,
      results,
    };
  }
}
