/** Isolated Shadow-DOM Form Assist drawer for external portal tabs. */
export class PortalFormAssistOverlay {
  static HOST_ID = "wmc-portal-form-assist-root";
  static ASSIST_ATTR = "data-wmc-form-assist";
  static WARN_RATIO = 0.9;
  static MSG = Object.freeze({
    FILL_FIELDS: "GEMX_PORTAL_FILL_FIELDS",
    UNDO_FILL: "GEMX_PORTAL_UNDO_FILL",
    RECAPTURE: "GEMX_PORTAL_RECAPTURE_PAGE",
  });

  /** Counts whitespace-delimited words in rawText. */
  static countWords(rawText = "") {
    const clean = String(rawText ?? "").trim();
    return clean ? clean.split(/\s+/).length : 0;
  }

  /** Evaluates character and word counts against optional field budgets. */
  static evaluateBudget(value = "", maxChars = null, maxWords = null) {
    const text = value === null || value === undefined ? "" : String(value);
    const charCount = text.length;
    const wordCount = PortalFormAssistOverlay.countWords(text);
    const charCap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.trunc(Number(maxChars)) : null;
    const wordCap = Number.isFinite(Number(maxWords)) && Number(maxWords) > 0 ? Math.trunc(Number(maxWords)) : null;
    const parts = [];
    let status = "none";
    const bump = (next) => {
      const rank = { none: 0, ok: 1, warn: 2, over: 3 };
      if (rank[next] > rank[status]) status = next;
    };
    if (charCap !== null) {
      parts.push(`${charCount}/${charCap} ch`);
      if (charCount > charCap) bump("over");
      else if (charCount >= charCap * PortalFormAssistOverlay.WARN_RATIO) bump("warn");
      else bump("ok");
    }
    if (wordCap !== null) {
      parts.push(`${wordCount}/${wordCap} w`);
      if (wordCount > wordCap) bump("over");
      else if (wordCount >= wordCap * PortalFormAssistOverlay.WARN_RATIO) bump("warn");
      else bump("ok");
    }
    return {
      charCount,
      wordCount,
      maxChars: charCap,
      maxWords: wordCap,
      status,
      label: parts.join(" · "),
    };
  }

  /** Returns isolated Shadow-DOM CSS rules for the Portal Form Assist drawer. */
  static getStyles() {
    return [
      ":host { all: initial; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 12px; color: #e2e8f0; }",
      ".wfa-panel { position: fixed; top: 16px; right: 16px; z-index: 2147483645; width: min(390px, calc(100vw - 24px)); max-height: calc(100vh - 32px); display: flex; flex-direction: column; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 10px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45); overflow: hidden; }",
      ".wfa-hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; padding: 10px 12px; background: rgba(30, 41, 59, 0.9); border-bottom: 1px solid rgba(148, 163, 184, 0.22); }",
      ".wfa-title { font-weight: 700; font-size: 13px; color: #f8fafc; }",
      ".wfa-meta { font-size: 11px; color: #93c5fd; margin-top: 2px; }",
      ".wfa-toolbar { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 12px; border-bottom: 1px solid rgba(148, 163, 184, 0.18); background: rgba(15, 23, 42, 0.85); }",
      ".wfa-status { padding: 6px 12px; font-size: 11px; color: #cbd5e1; background: rgba(30, 41, 59, 0.55); border-bottom: 1px solid rgba(148, 163, 184, 0.14); }",
      ".wfa-list { padding: 8px 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }",
      ".wfa-row { padding: 8px; border-radius: 8px; background: rgba(30, 41, 59, 0.72); border: 1px solid rgba(148, 163, 184, 0.22); display: flex; flex-direction: column; gap: 5px; }",
      ".wfa-row-aria { border-color: rgba(251, 191, 36, 0.55); }",
      ".wfa-row-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap; }",
      ".wfa-lbl { font-weight: 600; color: #f1f5f9; font-size: 11.5px; }",
      ".wfa-val { font-size: 11px; color: #cbd5e1; white-space: pre-wrap; word-break: break-word; max-height: 72px; overflow-y: auto; padding: 4px 6px; border-radius: 5px; background: rgba(15, 23, 42, 0.65); }",
      ".wfa-note { font-size: 10.5px; color: #94a3b8; }",
      ".wfa-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }",
      ".wfa-badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; }",
      ".wfa-badge-ok { background: rgba(22, 163, 74, 0.24); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.45); }",
      ".wfa-badge-warn { background: rgba(217, 119, 6, 0.26); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.5); }",
      ".wfa-badge-over { background: rgba(220, 38, 38, 0.3); color: #fca5a5; border: 1px solid rgba(248, 113, 113, 0.6); }",
      ".wfa-badge-aria { background: rgba(124, 58, 237, 0.28); color: #ddd6fe; border: 1px solid rgba(167, 139, 250, 0.5); }",
      "button.wfa-btn { appearance: none; border: 1px solid rgba(148, 163, 184, 0.35); background: rgba(30, 41, 59, 0.95); color: #f8fafc; border-radius: 6px; padding: 4px 8px; font-size: 11px; font-weight: 600; cursor: pointer; }",
      "button.wfa-btn:hover { background: rgba(51, 65, 85, 0.98); }",
      "button.wfa-btn:disabled { opacity: 0.45; cursor: not-allowed; }",
      "button.wfa-btn-primary { background: #1d4ed8; border-color: #60a5fa; }",
      "button.wfa-btn-copy-primary { background: #b45309; border-color: #fbbf24; }",
      "button.wfa-btn-warn { background: #92400e; border-color: #f59e0b; }",
    ].join("\n");
  }

  /** Copies text to clipboard using navigator.clipboard or a tagged fallback textarea. */
  static async copyValue(text = "", opts = {}) {
    const val = text === null || text === undefined ? "" : String(text);
    const clip = opts.clipboard !== undefined ? opts.clipboard : globalThis.navigator?.clipboard;
    if (clip && typeof clip.writeText === "function") {
      try {
        await clip.writeText(val);
        return { ok: true, method: "clipboard" };
      } catch {
        // Fall back to execCommand copy below.
      }
    }
    const doc = opts.doc || globalThis.document;
    if (!doc || typeof doc.createElement !== "function" || typeof doc.execCommand !== "function") {
      return { ok: false, error: "Clipboard unavailable." };
    }
    const ta = doc.createElement("textarea");
    ta.setAttribute(PortalFormAssistOverlay.ASSIST_ATTR, "1");
    ta.value = val;
    if (ta.style) {
      ta.style.position = "fixed";
      ta.style.opacity = "0";
    }
    (doc.body || doc.documentElement)?.appendChild?.(ta);
    ta.focus?.();
    ta.select?.();
    let ok = false;
    try {
      ok = Boolean(doc.execCommand("copy"));
    } finally {
      ta.remove?.();
    }
    return ok ? { ok: true, method: "execCommand" } : { ok: false, error: "Copy command failed." };
  }

  static _mkEl(doc, tag, cls = "", text = "") {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  }

  static _buildFieldRow(doc, field, callbacks, setStatus) {
    const isCopyOnly = Boolean(field?.copy_only) || String(field?.kind || "").toLowerCase() === "copy_only";
    const row = PortalFormAssistOverlay._mkEl(doc, "div", isCopyOnly ? "wfa-row wfa-row-aria" : "wfa-row");
    row.setAttribute("data-field-id", String(field?.field_id || ""));
    const top = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-row-top");
    top.appendChild(PortalFormAssistOverlay._mkEl(doc, "span", "wfa-lbl", String(field?.label || field?.field_id || "Field")));
    const badges = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-actions");
    if (isCopyOnly) {
      badges.appendChild(PortalFormAssistOverlay._mkEl(doc, "span", "wfa-badge wfa-badge-aria", "ARIA Copy"));
    }
    const budget = PortalFormAssistOverlay.evaluateBudget(field?.value, field?.max_chars, field?.max_words);
    if (budget.status !== "none") {
      badges.appendChild(PortalFormAssistOverlay._mkEl(doc, "span", `wfa-badge wfa-badge-${budget.status}`, budget.label));
    }
    top.appendChild(badges);
    row.appendChild(top);
    const valStr = field?.value === null || field?.value === undefined ? "" : String(field.value);
    row.appendChild(PortalFormAssistOverlay._mkEl(doc, "div", "wfa-val", valStr || "(empty)"));
    if (field?.note) {
      row.appendChild(PortalFormAssistOverlay._mkEl(doc, "div", "wfa-note", String(field.note)));
    }
    const acts = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-actions");
    if (!isCopyOnly) {
      const btnFill = PortalFormAssistOverlay._mkEl(doc, "button", "wfa-btn wfa-btn-primary", "Fill");
      btnFill.setAttribute("data-action", "fill-one");
      btnFill.addEventListener("click", async () => {
        const res = await callbacks.onFillOne?.(field);
        setStatus(res?.ok === false ? `Fill failed: ${res.reason || res.error || "blocked"}` : `Filled ${field.label || field.field_id}.`);
      });
      acts.appendChild(btnFill);
    }
    const copyCls = isCopyOnly ? "wfa-btn wfa-btn-copy-primary" : "wfa-btn";
    const btnCopy = PortalFormAssistOverlay._mkEl(doc, "button", copyCls, isCopyOnly ? "Copy Value (ARIA)" : "Copy");
    btnCopy.setAttribute("data-action", "copy-one");
    btnCopy.addEventListener("click", async () => {
      const res = callbacks.onCopy ? await callbacks.onCopy(valStr, field) : await PortalFormAssistOverlay.copyValue(valStr, { doc });
      setStatus(res?.ok ? `Copied ${field.label || field.field_id}.` : "Clipboard copy failed.");
    });
    acts.appendChild(btnCopy);
    row.appendChild(acts);
    return row;
  }

  /** Mounts or refreshes the isolated Shadow-DOM Form Assist drawer inside doc. */
  static mountOverlay(doc = globalThis.document, state = {}, callbacks = {}) {
    if (!doc || typeof doc.createElement !== "function") {
      return { ok: false, error: "Document unavailable." };
    }
    let host = doc.getElementById?.(PortalFormAssistOverlay.HOST_ID) || null;
    if (!host) {
      host = doc.createElement("div");
      host.id = PortalFormAssistOverlay.HOST_ID;
      host.setAttribute(PortalFormAssistOverlay.ASSIST_ATTR, "1");
      (doc.body || doc.documentElement)?.appendChild?.(host);
    } else {
      host.setAttribute(PortalFormAssistOverlay.ASSIST_ATTR, "1");
    }
    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadow.textContent = "";
    const styleEl = doc.createElement("style");
    styleEl.textContent = PortalFormAssistOverlay.getStyles();
    shadow.appendChild(styleEl);

    const panel = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-panel");
    const hdr = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-hdr");
    const hdrLeft = PortalFormAssistOverlay._mkEl(doc, "div");
    const formTitle = String(state?.form?.form_title || state?.title || "ChelaX Form Assist");
    hdrLeft.appendChild(PortalFormAssistOverlay._mkEl(doc, "div", "wfa-title", formTitle));
    const chatLabel = state?.linkedChat?.title || state?.linkedChat?.chatScope || "No linked Gemini chat";
    hdrLeft.appendChild(PortalFormAssistOverlay._mkEl(doc, "div", "wfa-meta", `Linked Gemini: ${chatLabel}`));
    hdr.appendChild(hdrLeft);
    const btnClose = PortalFormAssistOverlay._mkEl(doc, "button", "wfa-btn", "Close");
    btnClose.setAttribute("data-action", "close");
    btnClose.addEventListener("click", () => {
      callbacks.onClose?.();
      PortalFormAssistOverlay.unmountOverlay(doc);
    });
    hdr.appendChild(btnClose);
    panel.appendChild(hdr);

    const fields = Array.isArray(state?.form?.fields) ? state.form.fields : [];
    const safeFields = fields.filter((f) => !f?.copy_only && String(f?.kind || "").toLowerCase() !== "copy_only");
    const statusEl = PortalFormAssistOverlay._mkEl(
      doc,
      "div",
      "wfa-status",
      String(state?.statusText || `${fields.length} field(s) ready (${safeFields.length} auto-fill, ${fields.length - safeFields.length} ARIA copy).`)
    );
    const setStatus = (msg) => { statusEl.textContent = String(msg || ""); };

    const toolbar = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-toolbar");
    const btnFillAll = PortalFormAssistOverlay._mkEl(doc, "button", "wfa-btn wfa-btn-primary", "Fill All Safe Fields");
    btnFillAll.setAttribute("data-action", "fill-all");
    btnFillAll.disabled = safeFields.length === 0;
    const btnUndo = PortalFormAssistOverlay._mkEl(doc, "button", "wfa-btn wfa-btn-warn", "Undo Fill");
    btnUndo.setAttribute("data-action", "undo-fill");
    btnUndo.disabled = !state?.undoAvailable;
    const btnRecap = PortalFormAssistOverlay._mkEl(doc, "button", "wfa-btn", "Re-Capture");
    btnRecap.setAttribute("data-action", "recapture");

    btnFillAll.addEventListener("click", async () => {
      const res = await callbacks.onFillAll?.(safeFields);
      if (res?.undoAvailable) btnUndo.disabled = false;
      const n = Number(res?.counts?.filled ?? safeFields.length);
      setStatus(res?.ok === false ? `Fill error: ${res.error || "failed"}` : `Filled ${n} safe field(s).`);
    });
    btnUndo.addEventListener("click", async () => {
      const res = await callbacks.onUndo?.();
      if (res && Number(res.remainingBatches || 0) === 0) btnUndo.disabled = true;
      setStatus(res?.ok ? `Undid ${Number(res.restoredCount || 0)} field(s).` : "Nothing to undo.");
    });
    btnRecap.addEventListener("click", async () => {
      setStatus("Re-capturing page form...");
      const res = await callbacks.onRecapture?.();
      setStatus(res?.ok === false ? `Re-capture failed: ${res.error || "error"}` : "Form re-captured to linked Gemini chat.");
    });
    toolbar.appendChild(btnFillAll);
    toolbar.appendChild(btnUndo);
    toolbar.appendChild(btnRecap);
    panel.appendChild(toolbar);
    panel.appendChild(statusEl);

    const listEl = PortalFormAssistOverlay._mkEl(doc, "div", "wfa-list");
    for (const field of fields) {
      listEl.appendChild(PortalFormAssistOverlay._buildFieldRow(doc, field, callbacks, setStatus));
    }
    panel.appendChild(listEl);
    shadow.appendChild(panel);
    return {
      ok: true,
      host,
      shadow,
      fieldCount: fields.length,
      copyOnlyCount: fields.length - safeFields.length,
    };
  }

  /** Removes the mounted Portal Form Assist overlay host from doc if present. */
  static unmountOverlay(doc = globalThis.document) {
    const host = doc?.getElementById?.(PortalFormAssistOverlay.HOST_ID) || null;
    if (host && typeof host.remove === "function") {
      host.remove();
      return { ok: true, removed: true };
    }
    return { ok: true, removed: false };
  }

  /** Returns a zero-closure runner function for MV3 chrome.scripting.executeScript overlay mount. */
  static getInjectedOverlayFn() {
    return function runPortalFormAssistOverlayInjected(payload = {}, docOverride = null) {
      const doc = docOverride || document;
      const hostId = "wmc-portal-form-assist-root";
      const attr = "data-wmc-form-assist";
      let host = doc.getElementById?.(hostId) || null;
      if (payload?.action === "unmount") {
        host?.remove?.();
        return { ok: true, removed: Boolean(host) };
      }
      const sendMsg = (msg) => {
        if (typeof payload?.sendMessage === "function") return Promise.resolve(payload.sendMessage(msg));
        if (!globalThis.chrome?.runtime?.sendMessage) return Promise.resolve({ ok: false, error: "Runtime bridge unavailable." });
        return new Promise((resolve) => {
          try { globalThis.chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: true })); }
          catch (err) { resolve({ ok: false, error: String(err?.message || err) }); }
        });
      };
      const mk = (tag, cls = "", txt = "") => Object.assign(doc.createElement(tag), cls ? { className: cls } : {}, txt ? { textContent: txt } : {});
      const add = (parent, ...kids) => { kids.forEach((k) => k && parent.appendChild(k)); return parent; };
      const mkBtn = (cls, txt, action, onClick, disabled = false) => {
        const btn = mk("button", cls, txt);
        btn.setAttribute("data-action", action);
        btn.disabled = Boolean(disabled);
        btn.addEventListener("click", onClick);
        return btn;
      };
      const copyTxt = async (val) => {
        if (globalThis.navigator?.clipboard?.writeText) {
          try { await globalThis.navigator.clipboard.writeText(val); return true; } catch {}
        }
        const ta = Object.assign(mk("textarea"), { value: val });
        ta.setAttribute(attr, "1");
        (doc.body || doc.documentElement)?.appendChild?.(ta);
        ta.select?.();
        const ok = Boolean(doc.execCommand?.("copy"));
        ta.remove?.();
        return ok;
      };
      const evalBudget = (val, maxC, maxW) => {
        const s = val == null ? "" : String(val);
        const rank = { none: 0, ok: 1, warn: 2, over: 3 };
        const parts = [];
        let status = "none";
        for (const [n, cap, u] of [[s.length, maxC, "ch"], [s.trim() ? s.trim().split(/\s+/).length : 0, maxW, "w"]]) {
          if (!(Number(cap) > 0)) continue;
          parts.push(`${n}/${Math.trunc(cap)} ${u}`);
          const next = n > cap ? "over" : n >= cap * 0.9 ? "warn" : "ok";
          if (rank[next] > rank[status]) status = next;
        }
        return { status, label: parts.join(" · ") };
      };
      if (!host) {
        host = Object.assign(mk("div"), { id: hostId });
        (doc.body || doc.documentElement)?.appendChild?.(host);
      }
      host.setAttribute(attr, "1");
      const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
      shadow.textContent = "";
      shadow.appendChild(mk("style", "", String(payload?.styles || ":host{all:initial;font-family:sans-serif;color:#e2e8f0}.wfa-panel{position:fixed;top:16px;right:16px;z-index:2147483645;width:380px;max-height:90vh;display:flex;flex-direction:column;background:#0f172a;border:1px solid #475569;border-radius:10px;overflow:hidden}")));
      const fields = Array.isArray(payload?.form?.fields) ? payload.form.fields : [];
      const safe = fields.filter((f) => !f?.copy_only && String(f?.kind || "").toLowerCase() !== "copy_only");
      const hdr = add(mk("div", "wfa-hdr"), add(mk("div"), mk("div", "wfa-title", String(payload?.form?.form_title || "ChelaX Form Assist")), mk("div", "wfa-meta", `Linked Gemini: ${payload?.linkedChat?.title || payload?.linkedChat?.chatScope || "Unlinked"}`)), mkBtn("wfa-btn", "Close", "close", () => host.remove?.()));
      const statusEl = mk("div", "wfa-status", String(payload?.statusText || `${fields.length} field(s) ready.`));
      const btnUndo = mkBtn("wfa-btn wfa-btn-warn", "Undo Fill", "undo-fill", async () => {
        const r = await sendMsg({ type: "GEMX_PORTAL_UNDO_FILL" });
        if (r && Number(r.remainingBatches || 0) === 0) btnUndo.disabled = true;
        statusEl.textContent = r?.ok ? `Undid ${Number(r.restoredCount || 0)} field(s).` : "Nothing to undo.";
      }, !payload?.undoAvailable);
      const runFill = async (items, okText) => {
        const r = await sendMsg({ type: "GEMX_PORTAL_FILL_FIELDS", fields: items });
        if (r?.undoAvailable) btnUndo.disabled = false;
        statusEl.textContent = r?.ok === false ? `Fill error: ${r.error || "failed"}` : okText(r);
      };
      const bar = add(mk("div", "wfa-toolbar"), mkBtn("wfa-btn wfa-btn-primary", "Fill All Safe Fields", "fill-all", () => runFill(safe, (r) => `Filled ${Number(r?.counts?.filled ?? safe.length)} safe field(s).`), safe.length === 0), btnUndo, mkBtn("wfa-btn", "Re-Capture", "recapture", async () => {
        statusEl.textContent = "Re-capturing page form...";
        const r = await sendMsg({ type: "GEMX_PORTAL_RECAPTURE_PAGE" });
        statusEl.textContent = r?.ok === false ? `Re-capture failed: ${r.error || "error"}` : "Form re-captured.";
      }));
      const list = mk("div", "wfa-list");
      for (const f of fields) {
        const isAria = Boolean(f?.copy_only) || String(f?.kind || "").toLowerCase() === "copy_only";
        const lbl = String(f?.label || f?.field_id || "Field");
        const val = f?.value == null ? "" : String(f.value);
        const bg = evalBudget(f?.value, f?.max_chars, f?.max_words);
        const bWrap = add(mk("div", "wfa-actions"), isAria ? mk("span", "wfa-badge wfa-badge-aria", "ARIA Copy") : null, bg.status !== "none" ? mk("span", `wfa-badge wfa-badge-${bg.status}`, bg.label) : null);
        const top = add(mk("div", "wfa-row-top"), mk("span", "wfa-lbl", lbl), bWrap);
        const acts = add(mk("div", "wfa-actions"), !isAria ? mkBtn("wfa-btn wfa-btn-primary", "Fill", "fill-one", () => runFill([f], () => `Filled ${lbl}.`)) : null, mkBtn(isAria ? "wfa-btn wfa-btn-copy-primary" : "wfa-btn", isAria ? "Copy Value (ARIA)" : "Copy", "copy-one", async () => { statusEl.textContent = (await copyTxt(val)) ? `Copied ${lbl}.` : "Copy failed."; }));
        list.appendChild(add(mk("div", isAria ? "wfa-row wfa-row-aria" : "wfa-row"), top, mk("div", "wfa-val", val || "(empty)"), acts));
      }
      shadow.appendChild(add(mk("div", "wfa-panel"), hdr, bar, statusEl, list));
      return { ok: true, fieldCount: fields.length, copyOnlyCount: fields.length - safe.length };
    };
  }
}
