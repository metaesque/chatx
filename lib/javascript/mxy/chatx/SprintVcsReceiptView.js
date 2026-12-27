/**
 * SprintVcsReceiptView.js
 * Renders sealed commit SHA12 / sprint branch receipts and 1-click Seal button
 * inside the ChelaX Sprint Drawer without adding lines to SprintHudRenderer.
 */

/** Renders per-sprint VCS seal receipts and manual seal triggers in Sprint Drawer. */
export class SprintVcsReceiptView {
  static RECEIPT_BAR_ID = "gxSprintVcsReceipt";
  static BTN_SEAL_ID = "gxBtnSprintVcsSeal";

  /** Resolve active VCS seal metadata from options, controller state, or ledger. */
  static resolveSeal(ctrl = null, opts = {}) {
    const candidates = [
      opts?.vcsSeal,
      ctrl?.state?.vcsSeal,
      ctrl?.state?.serverLedger?.vcs_seal,
      ctrl?.state?.plan?.vcs_seal,
    ];
    for (const cand of candidates) {
      if (cand && typeof cand === "object" && (cand.commit_sha12 || cand.branch || cand.error)) {
        return cand;
      }
    }
    return null;
  }

  /** Format compact provider and remote badge label for a VCS receipt. */
  static formatProviderBadge(seal = null) {
    const prov = String(seal?.provider || "github").trim() || "github";
    const remote = String(seal?.remote || "origin").trim();
    return remote ? `${prov}/${remote}` : prov;
  }

  /** Format human-readable Sprint Drawer receipt text for commit SHA12 and branch. */
  static formatReceiptText(seal = null, sprintId = "") {
    if (seal && seal.ok !== false && seal.commit_sha12 && seal.branch) {
      const parts = [`Sealed ${seal.branch} (${seal.commit_sha12})`];
      if (seal.ff_main_applied) parts.push("ff main");
      if (seal.pushed_at) parts.push("pushed");
      return parts.join(" | ");
    }
    if (seal && seal.error) {
      return `VCS seal warning: ${String(seal.error).slice(0, 96)}`;
    }
    const sid = String(sprintId || "").trim();
    return sid ? `VCS: sprint/${sid} not sealed` : "VCS: not sealed";
  }

  /** Invoke POST /sprint-ledger git_seal via bridge and cache receipt on state. */
  static async triggerManualSeal(ctrl, opts = {}) {
    const sprintId = String(
      opts.sprintId || ctrl?.state?.plan?.sprint_id || ctrl?.state?.sprintId || ""
    ).trim();
    const bridge = opts.bridge || ctrl?.bridge || null;
    if (!sprintId) {
      return { ok: false, vcsSeal: null, error: "No active sprint_id to seal." };
    }
    if (!bridge || typeof bridge.sprintLedger !== "function") {
      return { ok: false, vcsSeal: null, error: "Bridge sprintLedger client unavailable." };
    }
    try {
      const res = await bridge.sprintLedger({
        op: "git_seal",
        sprintId,
        dryRun: Boolean(opts.dryRun),
      });
      const seal = res?.data?.vcs_seal || (res?.data?.commit_sha12 ? res.data : null);
      if (res?.ok && seal && seal.ok !== false) {
        if (ctrl && ctrl.state) ctrl.state.vcsSeal = seal;
        opts.onSealed?.(seal);
        opts.onNotify?.(`Sealed ${seal.branch} (${seal.commit_sha12})`, false);
        return { ok: true, vcsSeal: seal, error: null };
      }
      const errMsg = String(res?.data?.error || res?.error || "VCS seal failed.");
      if (ctrl && ctrl.state) ctrl.state.vcsSeal = { ok: false, sprint_id: sprintId, error: errMsg };
      opts.onNotify?.(errMsg, true);
      return { ok: false, vcsSeal: null, error: errMsg };
    } catch (err) {
      const errMsg = String(err?.message || err || "VCS seal request failed.");
      opts.onNotify?.(errMsg, true);
      return { ok: false, vcsSeal: null, error: errMsg };
    }
  }

  /** Mount or refresh the VCS commit SHA12 receipt and Seal button in drawerBodyEl. */
  static mountReceipt(drawerBodyEl, ctrl, opts = {}) {
    const doc = opts.doc || (typeof globalThis !== "undefined" ? globalThis.document : null);
    if (!drawerBodyEl || !doc || typeof doc.createElement !== "function") return null;
    const prev = typeof drawerBodyEl.querySelector === "function"
      ? drawerBodyEl.querySelector(`#${SprintVcsReceiptView.RECEIPT_BAR_ID}`)
      : null;
    if (prev && typeof prev.remove === "function") prev.remove();

    const sprintId = String(
      opts.sprintId || ctrl?.state?.plan?.sprint_id || ctrl?.state?.sprintId || ""
    ).trim();
    const seal = SprintVcsReceiptView.resolveSeal(ctrl, opts);
    if (!sprintId && !seal) return null;

    const bar = doc.createElement("div");
    bar.id = SprintVcsReceiptView.RECEIPT_BAR_ID;
    bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border:1px solid rgba(56,189,248,0.28);border-radius:6px;background:rgba(15,23,42,0.5);font-size:11px;color:#e2e8f0;";

    const left = doc.createElement("span");
    left.style.cssText = "display:inline-flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;";

    const badge = doc.createElement("span");
    badge.className = "gx-vcs-badge";
    badge.style.cssText = "padding:1px 5px;border-radius:4px;background:rgba(56,189,248,0.16);color:#7dd3fc;font-family:monospace;font-size:10px;";
    badge.textContent = SprintVcsReceiptView.formatProviderBadge(seal);

    const summary = doc.createElement("span");
    summary.className = "gx-vcs-summary";
    summary.style.cssText = "font-family:monospace;font-size:11px;color:#e2e8f0;";
    summary.textContent = SprintVcsReceiptView.formatReceiptText(seal, sprintId);

    left.appendChild(badge);
    left.appendChild(summary);
    bar.appendChild(left);

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.id = SprintVcsReceiptView.BTN_SEAL_ID;
    btn.className = "gx-btn";
    btn.textContent = seal && seal.commit_sha12 ? "Re-Seal" : "Seal Sprint";
    let busy = false;
    btn.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      btn.disabled = true;
      btn.textContent = "Sealing...";
      try {
        const out = await SprintVcsReceiptView.triggerManualSeal(ctrl, opts);
        const latest = out.vcsSeal || SprintVcsReceiptView.resolveSeal(ctrl, opts);
        badge.textContent = SprintVcsReceiptView.formatProviderBadge(latest);
        summary.textContent = SprintVcsReceiptView.formatReceiptText(latest, sprintId);
        btn.textContent = latest && latest.commit_sha12 ? "Re-Seal" : "Seal Sprint";
      } finally {
        busy = false;
        btn.disabled = false;
      }
    });
    bar.appendChild(btn);
    drawerBodyEl.appendChild(bar);
    return bar;
  }
}
