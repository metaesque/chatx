/** Adapter unifying Mode B EMAIL_READ and EMAIL_DRAFT detection, CSS, and HUD mounting. */

import { EmailDraftCardController } from "./EmailDraftCardController.js";
import { EmailReadCardController } from "./EmailReadCardController.js";

const STYLE_TAG_ID = "gx-email-card-styles";

/** Encapsulates EMAIL_READ/EMAIL_DRAFT channel detection, labels, CSS, and HUD bar mounting. */
export class EmailCardMountAdapter {
  static LABELS = Object.freeze({
    READ_STAGE: "📧 Read & Stage",
    READ_SEND: "🚀 Read & Send",
    DRAFT_IMAP: "📥 Stage IMAP Draft",
    DRAFT_EML: "💾 Save .eml Only",
    DRAFT_COPY: "📋 Copy Body",
    BAR_EMAIL_READ: "📧 EMAIL_READ",
    BAR_EMAIL_DRAFT: "✉️ EMAIL_DRAFT (Human-Gated)",
  });

  /** Initializes EmailReadCardController and human-gated EmailDraftCardController. */
  constructor(opts = {}) {
    this.emailReadController =
      opts.emailReadController ||
      new EmailReadCardController({
        bridge: opts.bridge || null,
        injector: opts.injector || null,
        runtimeMessenger: opts.runtimeMessenger || null,
        getPathScope: opts.getPathScope,
        sessionStorage: opts.sessionStorage,
        onNotify: opts.onNotify,
        onEmailReadCompleted: opts.onEmailReadCompleted,
      });
    this.emailDraftController =
      opts.emailDraftController ||
      new EmailDraftCardController({
        bridge: opts.bridge || null,
        onNotify: opts.onNotify,
        copyFn: opts.copyFn,
      });
  }

  /** Returns Shadow-DOM CSS rules for EMAIL_READ and EMAIL_DRAFT card surfaces. */
  static getStyles() {
    return [
      ".gx-email-read-panel{font:12px/1.4 system-ui,sans-serif;background:#161b22;color:#e6edf3;border:1px solid #30363d;border-radius:8px;padding:8px 10px;margin-top:6px}",
      ".gx-email-meta{font-size:11px;color:#c9d1d9;word-break:break-word}",
      ".gx-email-pack-receipt{margin-top:5px;padding:4px 7px;background:#122d1e;border:1px solid #2ea043;border-radius:4px;color:#7ee787;font-size:11px}",
      ".gx-email-error{margin-top:5px;padding:5px 7px;background:#3a1619;border:1px solid #f85149;border-radius:4px;color:#ffa198;font-size:11px}",
      ".gx-email-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}",
      ".gx-email-read-stage,.gx-email-read-send{cursor:pointer;border:1px solid #30363d;border-radius:5px;padding:4px 9px;background:#21262d;color:#e6edf3;font-size:12px}",
      ".gx-email-read-send{background:#1f6feb;border-color:#388bfd;color:#fff}",
      EmailDraftCardController.getStyles(),
    ].join("\n");
  }

  /** Enriches GemxConfig.inspectCapturePayload metadata with EMAIL_READ/EMAIL_DRAFT fields. */
  static enrichCaptureMeta(scanState, baseMeta = {}) {
    const channels = scanState?.channels instanceof Set ? scanState.channels : new Set();
    const list = Array.from(channels);
    const hasEmailReadBlock = channels.has("EMAIL_READ");
    const hasEmailDraftBlock = channels.has("EMAIL_DRAFT");
    const isReadOnlyDiscoveryBlock =
      list.length > 0 &&
      list.every((ch) => ch === "READ" || ch === "PROBE" || ch === "EMAIL_READ");
    return {
      ...baseMeta,
      hasEmailReadBlock,
      isEmailReadOnlyBlock: hasEmailReadBlock && channels.size === 1,
      hasEmailDraftBlock,
      isEmailDraftOnlyBlock: hasEmailDraftBlock && channels.size === 1,
      isReadOnlyDiscoveryBlock,
      emailReadPayloads: Array.isArray(scanState?.emailReadPayloads)
        ? scanState.emailReadPayloads
        : [],
      emailDraftPayloads: Array.isArray(scanState?.emailDraftPayloads)
        ? scanState.emailDraftPayloads
        : [],
    };
  }

  /** Returns true when block contains only EMAIL_READ and/or EMAIL_DRAFT channels. */
  static isEmailOnlyBlock(block = null) {
    if (!block) return false;
    const chs = Array.isArray(block.channels) ? block.channels : [];
    if (!chs.length) {
      return Boolean(block.isEmailReadOnlyBlock || block.isEmailDraftOnlyBlock);
    }
    return chs.every((ch) => ch === "EMAIL_READ" || ch === "EMAIL_DRAFT");
  }

  /** Formats a compact Mode B bottom-bar summary string for email capture blocks. */
  static formatChannelSummary(block = null) {
    if (!block) return "";
    const parts = [];
    if (block.hasEmailReadBlock) {
      const info = EmailReadCardController.parseBlockEmailReadInfo(block);
      const count = info.requests.length;
      parts.push(
        count > 1
          ? `${EmailCardMountAdapter.LABELS.BAR_EMAIL_READ} (${count})`
          : EmailCardMountAdapter.LABELS.BAR_EMAIL_READ
      );
    }
    if (block.hasEmailDraftBlock) {
      parts.push(EmailCardMountAdapter.LABELS.BAR_EMAIL_DRAFT);
    }
    return parts.join(" + ");
  }

  /** Synchronizes chat path scope onto the underlying EMAIL_READ controller. */
  syncPathScope(nextScope) {
    this.emailReadController?.syncPathScope?.(nextScope);
  }

  /** Injects EMAIL_READ and EMAIL_DRAFT Shadow-DOM styles idempotently onto root. */
  mountStyles(shadowRoot, doc = globalThis.document) {
    if (!shadowRoot || !doc || typeof doc.createElement !== "function") return null;
    const existing = shadowRoot.getElementById?.(STYLE_TAG_ID) || shadowRoot.querySelector?.(`#${STYLE_TAG_ID}`);
    if (existing) return existing;
    const styleEl = doc.createElement("style");
    styleEl.id = STYLE_TAG_ID;
    styleEl.textContent = EmailCardMountAdapter.getStyles();
    shadowRoot.appendChild(styleEl);
    return styleEl;
  }

  /** Mounts EMAIL_READ and/or human-gated EMAIL_DRAFT workbench panels under bottomBar. */
  decorateBlock(doc, block, bottomBar, opts = {}) {
    const out = { mountedRead: false, mountedDraft: false, readPanel: null, draftHost: null };
    if (!doc || !block || !bottomBar) return out;
    const onRefresh = typeof opts.onRefresh === "function" ? opts.onRefresh : null;
    if (block.hasEmailReadBlock) {
      out.readPanel = this.emailReadController.renderWorkbenchPanel(
        doc,
        block,
        bottomBar,
        onRefresh
      );
      out.mountedRead = Boolean(out.readPanel);
    }
    if (block.hasEmailDraftBlock) {
      out.draftHost = this.emailDraftController.renderWorkbenchPanel(
        doc,
        block,
        bottomBar,
        onRefresh
      );
      out.mountedDraft = Boolean(out.draftHost);
    }
    return out;
  }

  /** Auto-evaluates eligible EMAIL_READ blocks while unconditionally skipping EMAIL_DRAFT. */
  async evaluateAutoEmailRead(turn, block, ctx = {}) {
    if (!turn || !block || block.hasEmailDraftBlock) {
      return { ok: false, skipped: true, reason: "human_gated_or_missing" };
    }
    if (!block.hasEmailReadBlock) {
      return { ok: false, skipped: true, reason: "not_email_read" };
    }
    const ok = this.emailReadController.shouldAutoEvaluateBlock(
      turn,
      block,
      Boolean(ctx.isLastTurn),
      Boolean(ctx.bridgeOnline),
      Boolean(ctx.compactedDetected)
    );
    if (!ok) return { ok: false, skipped: true, reason: "ineligible" };
    return await this.emailReadController.evaluateAutoRead(
      block,
      {
        autoSend: Boolean(ctx.autoSend),
        gearTag: ctx.gearTag || "",
        turnNumber: turn.turnNumber || block.turnNumber || 1,
      },
      ctx.onNotify || null
    );
  }
}
