/** Framework-safe external web form filler with ARIA Copy fallback and Undo Fill. */
export class PortalFormFiller {
  static ASSIST_ATTR = "data-wmc-form-assist";
  static UNDO_STORE_KEY = "__WMC_PORTAL_FORM_UNDO__";
  static BLOCKED_INPUT_TYPES = Object.freeze([
    "password",
    "hidden",
    "submit",
    "button",
    "reset",
    "image",
    "file",
  ]);
  static ARIA_COPY_ROLES = Object.freeze([
    "combobox",
    "listbox",
    "textbox",
    "spinbutton",
    "slider",
  ]);
  static SENSITIVE_KEY_RE = new RegExp(
    "(?:^|[^a-z0-9])(" +
      "password|passwd|pwd|passcode|secret|" +
      "cvv|cvc|card[_-]?num(?:ber)?|credit[_-]?card|cc[_-]?num|" +
      "payment|iban|routing[_-]?num(?:ber)?|bank[_-]?account|" +
      "ssn|sin|tax[_-]?id|" +
      "otp|mfa|totp|2fa|two[_-]?factor|auth[_-]?code|" +
      "csrf|xsrf|viewstate|__viewstate|requestverificationtoken|" +
      "verification[_-]?token|captcha|bearer|api[_-]?key" +
      ")(?:$|[^a-z0-9])",
    "i"
  );
  static NAV_ACTION_RE =
    /\b(?:submit|save|continue|next|finish|confirm|checkout|pay|delete|logout|sign\s*out)\b/i;

  /** Returns blocked status and reason when el or fieldSpec is sensitive, submit, or overlay. */
  static isBlockedTarget(el, fieldSpec = {}) {
    if (!el) return { blocked: true, reason: "missing_element" };
    if (typeof el.closest === "function" && el.closest(`[${PortalFormFiller.ASSIST_ATTR}="1"]`)) {
      return { blocked: true, reason: "assist_overlay" };
    }
    for (let cur = el; cur; cur = cur.parentElement || null) {
      if (cur.getAttribute?.(PortalFormFiller.ASSIST_ATTR) === "1") {
        return { blocked: true, reason: "assist_overlay" };
      }
    }
    if (el.disabled || el.readOnly || el.hidden) {
      return { blocked: true, reason: "disabled_or_readonly" };
    }
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
    const role = String(el.getAttribute?.("role") || "").toLowerCase();
    if (tag === "button" || tag === "a" || role === "button" || role === "link") {
      return { blocked: true, reason: "submit_or_navigation" };
    }
    if (tag === "input" && PortalFormFiller.BLOCKED_INPUT_TYPES.includes(type)) {
      const reason = type === "password" || type === "hidden" ? "sensitive_input_type" : "submit_or_navigation";
      return { blocked: true, reason };
    }
    if (type === "submit" || String(fieldSpec?.kind || "").toLowerCase() === "submit") {
      return { blocked: true, reason: "submit_or_navigation" };
    }
    const probe = [
      el.id,
      el.name,
      el.getAttribute?.("autocomplete"),
      el.getAttribute?.("aria-label"),
      fieldSpec?.field_id,
      fieldSpec?.selector,
      fieldSpec?.label,
    ]
      .filter(Boolean)
      .join(" ");
    if (PortalFormFiller.SENSITIVE_KEY_RE.test(probe)) {
      return { blocked: true, reason: "sensitive_field_key" };
    }
    if (
      tag !== "input" &&
      tag !== "textarea" &&
      tag !== "select" &&
      PortalFormFiller.NAV_ACTION_RE.test(String(el.textContent || ""))
    ) {
      return { blocked: true, reason: "submit_or_navigation" };
    }
    return { blocked: false, reason: "" };
  }

  /** Returns true when el or fieldSpec is a custom ARIA or contenteditable copy-only widget. */
  static isCopyOnlyWidget(el, fieldSpec = {}) {
    if (fieldSpec?.copy_only === true || String(fieldSpec?.kind || "").toLowerCase() === "copy_only") {
      return true;
    }
    if (!el) return false;
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return false;
    const role = String(el.getAttribute?.("role") || "").toLowerCase();
    const editable = el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true";
    return editable || PortalFormFiller.ARIA_COPY_ROLES.includes(role);
  }

  /** Resolves a matching DOM control for fieldSpec via selector, id, or name fallback. */
  static findControl(doc, fieldSpec = {}) {
    if (!doc) return null;
    const sel = String(fieldSpec?.selector || "").trim();
    if (sel && typeof doc.querySelector === "function") {
      try {
        const direct = doc.querySelector(sel);
        if (direct) return direct;
      } catch {
        // Ignore invalid selector and try deterministic fallbacks.
      }
    }
    const fid = String(fieldSpec?.field_id || "").trim();
    if (fid && typeof doc.getElementById === "function") {
      const byId = doc.getElementById(fid);
      if (byId) return byId;
    }
    if (fid && typeof doc.querySelector === "function") {
      const esc = fid.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return doc.querySelector(`[name="${esc}"]`);
    }
    return null;
  }

  /** Mutates a native control via prototype setters, resets React tracker, and fires events. */
  static applyNativeValue(el, rawValue, opts = {}) {
    const win = opts.win || el?.ownerDocument?.defaultView || globalThis;
    const tag = String(el?.tagName || "").toLowerCase();
    const type = String(el?.type || el?.getAttribute?.("type") || "").toLowerCase();
    const isCheckable = tag === "input" && (type === "checkbox" || type === "radio");
    const protoCtor =
      tag === "textarea"
        ? win?.HTMLTextAreaElement
        : tag === "select"
          ? win?.HTMLSelectElement
          : win?.HTMLInputElement;
    const propName = isCheckable ? "checked" : "value";
    const protoDesc = protoCtor?.prototype
      ? Object.getOwnPropertyDescriptor(protoCtor.prototype, propName)
      : null;
    const prevValue = isCheckable ? Boolean(el.checked) : String(el.value ?? "");
    let nextValue = rawValue;

    if (isCheckable) {
      nextValue = typeof rawValue === "boolean" ? rawValue : /^(true|1|yes|on)$/i.test(String(rawValue ?? ""));
    } else if (tag === "select") {
      const targetStr = String(rawValue ?? "");
      const optsList = Array.from(el.options || []);
      let matched = optsList.find((o) => String(o.value ?? "") === targetStr);
      if (!matched) {
        const low = targetStr.trim().toLowerCase();
        matched = optsList.find(
          (o) =>
            String(o.value ?? "").trim().toLowerCase() === low ||
            String(o.textContent ?? o.label ?? "").trim().toLowerCase() === low
        );
      }
      if (optsList.length > 0 && !matched) {
        return { ok: false, reason: "option_not_found" };
      }
      nextValue = matched ? String(matched.value ?? "") : targetStr;
    } else {
      nextValue = rawValue === null || rawValue === undefined ? "" : String(rawValue);
    }

    if (protoDesc && typeof protoDesc.set === "function") {
      protoDesc.set.call(el, nextValue);
    } else {
      el[propName] = nextValue;
    }
    if (el._valueTracker && typeof el._valueTracker.setValue === "function") {
      el._valueTracker.setValue(isCheckable ? String(prevValue) : prevValue);
    }
    const EventCtor = win?.Event || globalThis.Event;
    if (typeof el.dispatchEvent === "function" && typeof EventCtor === "function") {
      for (const evtName of ["input", "change", "blur"]) {
        el.dispatchEvent(new EventCtor(evtName, { bubbles: true, cancelable: false }));
      }
    }
    return { ok: true, appliedValue: nextValue };
  }

  /** Fills a single field safely, returning status, reason, and pre-fill undo snapshot. */
  static fillField(doc, fieldSpec = {}, opts = {}) {
    const fieldId = String(fieldSpec?.field_id || fieldSpec?.selector || "");
    const el = PortalFormFiller.findControl(doc, fieldSpec);
    if (!el) {
      return { field_id: fieldId, selector: String(fieldSpec?.selector || ""), status: "not_found", reason: "control_not_found" };
    }
    const block = PortalFormFiller.isBlockedTarget(el, fieldSpec);
    if (block.blocked) {
      return { field_id: fieldId, selector: String(fieldSpec?.selector || ""), status: "blocked", reason: block.reason };
    }
    if (PortalFormFiller.isCopyOnlyWidget(el, fieldSpec)) {
      return {
        field_id: fieldId,
        selector: String(fieldSpec?.selector || ""),
        status: "copy_only",
        reason: "custom_aria_widget",
        value: fieldSpec?.value ?? "",
      };
    }
    const tag = String(el.tagName || "").toLowerCase();
    const type = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
    const snapshot = {
      field_id: fieldId,
      selector: String(fieldSpec?.selector || ""),
      tag,
      type,
      prevValue: String(el.value ?? ""),
      prevChecked: Boolean(el.checked),
      prevSelectedIndex: typeof el.selectedIndex === "number" ? el.selectedIndex : -1,
    };
    const res = PortalFormFiller.applyNativeValue(el, fieldSpec?.value, opts);
    if (!res.ok) {
      return { field_id: fieldId, selector: snapshot.selector, status: "error", reason: res.reason || "apply_failed" };
    }
    return {
      field_id: fieldId,
      selector: snapshot.selector,
      status: "filled",
      appliedValue: res.appliedValue,
      snapshot,
    };
  }

  /** Fills a batch of fields safely, recording an Undo Fill snapshot stack without submitting. */
  static fillFields(doc, fields = [], opts = {}) {
    const items = Array.isArray(fields) ? fields : [];
    const results = [];
    const snapshots = [];
    const counts = { filled: 0, copy_only: 0, blocked: 0, not_found: 0, error: 0 };
    for (const spec of items) {
      const r = PortalFormFiller.fillField(doc, spec, opts);
      results.push(r);
      if (counts[r.status] !== undefined) counts[r.status] += 1;
      if (r.status === "filled" && r.snapshot) snapshots.push(r.snapshot);
    }
    const undoBatch = snapshots.length > 0 ? { ts: Date.now(), entries: snapshots } : null;
    const store = Array.isArray(opts.undoStore)
      ? opts.undoStore
      : opts.win
        ? (opts.win[PortalFormFiller.UNDO_STORE_KEY] = Array.isArray(opts.win[PortalFormFiller.UNDO_STORE_KEY])
            ? opts.win[PortalFormFiller.UNDO_STORE_KEY]
            : [])
        : null;
    if (undoBatch && store) {
      store.push(undoBatch);
      while (store.length > 20) store.shift();
    }
    return {
      ok: true,
      counts,
      results,
      undoAvailable: Boolean(undoBatch || (store && store.length > 0)),
      undoBatch,
    };
  }

  /** Restores the most recent pre-fill snapshot batch through native prototype setters. */
  static undoFill(doc, explicitBatch = null, opts = {}) {
    const store = Array.isArray(opts.undoStore)
      ? opts.undoStore
      : opts.win && Array.isArray(opts.win[PortalFormFiller.UNDO_STORE_KEY])
        ? opts.win[PortalFormFiller.UNDO_STORE_KEY]
        : null;
    const batch = explicitBatch || (store && store.length > 0 ? store.pop() : null);
    if (!batch || !Array.isArray(batch.entries) || batch.entries.length === 0) {
      return { ok: false, restoredCount: 0, failedCount: 0, remainingBatches: store ? store.length : 0, reason: "no_undo_snapshot" };
    }
    let restoredCount = 0;
    let failedCount = 0;
    for (let i = batch.entries.length - 1; i >= 0; i -= 1) {
      const snap = batch.entries[i];
      const el = PortalFormFiller.findControl(doc, snap);
      if (!el || PortalFormFiller.isBlockedTarget(el, snap).blocked) {
        failedCount += 1;
        continue;
      }
      const isCheckable = snap.tag === "input" && (snap.type === "checkbox" || snap.type === "radio");
      const restoreVal = isCheckable ? snap.prevChecked : snap.prevValue;
      const res = PortalFormFiller.applyNativeValue(el, restoreVal, opts);
      if (res.ok) restoredCount += 1;
      else failedCount += 1;
    }
    return {
      ok: restoredCount > 0 || failedCount === 0,
      restoredCount,
      failedCount,
      remainingBatches: store ? store.length : 0,
    };
  }

  /** Returns a zero-closure runner function for MV3 chrome.scripting.executeScript fill/undo. */
  static getInjectedFillerFn() {
    return function runPortalFormFillerInjected(req = {}, docOverride = null) {
      const doc = docOverride || document;
      const win = doc?.defaultView || globalThis;
      const storeKey = "__WMC_PORTAL_FORM_UNDO__";
      const blockedTypes = new Set(["password", "hidden", "submit", "button", "reset", "image", "file"]);
      const ariaRoles = new Set(["combobox", "listbox", "textbox", "spinbutton", "slider"]);
      const sensRe = /(?:^|[^a-z0-9])(password|passwd|pwd|passcode|secret|cvv|cvc|card[_-]?num(?:ber)?|credit[_-]?card|cc[_-]?num|payment|iban|routing[_-]?num(?:ber)?|bank[_-]?account|ssn|sin|tax[_-]?id|otp|mfa|totp|2fa|two[_-]?factor|auth[_-]?code|csrf|xsrf|viewstate|__viewstate|requestverificationtoken|verification[_-]?token|captcha|bearer|api[_-]?key)(?:$|[^a-z0-9])/i;
      const navRe = /\b(?:submit|save|continue|next|finish|confirm|checkout|pay|delete|logout|sign\s*out)\b/i;
      const isAssist = (el) => {
        if (typeof el.closest === "function" && el.closest('[data-wmc-form-assist="1"]')) return true;
        for (let c = el; c; c = c.parentElement || null) {
          if (c.getAttribute?.("data-wmc-form-assist") === "1") return true;
        }
        return false;
      };
      const checkBlocked = (el, spec) => {
        if (!el) return "missing_element";
        if (isAssist(el)) return "assist_overlay";
        if (el.disabled || el.readOnly || el.hidden) return "disabled_or_readonly";
        const tag = String(el.tagName || "").toLowerCase();
        const type = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
        const role = String(el.getAttribute?.("role") || "").toLowerCase();
        if (tag === "button" || tag === "a" || role === "button" || role === "link") return "submit_or_navigation";
        if (tag === "input" && blockedTypes.has(type)) return type === "password" || type === "hidden" ? "sensitive_input_type" : "submit_or_navigation";
        if (type === "submit" || String(spec?.kind || "").toLowerCase() === "submit") return "submit_or_navigation";
        const probe = [el.id, el.name, el.getAttribute?.("autocomplete"), el.getAttribute?.("aria-label"), spec?.field_id, spec?.selector, spec?.label].filter(Boolean).join(" ");
        if (sensRe.test(probe)) return "sensitive_field_key";
        if (tag !== "input" && tag !== "textarea" && tag !== "select" && navRe.test(String(el.textContent || ""))) return "submit_or_navigation";
        return "";
      };
      const findEl = (spec) => {
        const sel = String(spec?.selector || "").trim();
        if (sel && doc.querySelector) { try { const e = doc.querySelector(sel); if (e) return e; } catch {} }
        const fid = String(spec?.field_id || "").trim();
        if (fid && doc.getElementById) { const e = doc.getElementById(fid); if (e) return e; }
        if (fid && doc.querySelector) return doc.querySelector(`[name="${fid.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`);
        return null;
      };
      const applyVal = (el, rawVal) => {
        const tag = String(el.tagName || "").toLowerCase();
        const type = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
        const isChk = tag === "input" && (type === "checkbox" || type === "radio");
        const ctor = tag === "textarea" ? win?.HTMLTextAreaElement : tag === "select" ? win?.HTMLSelectElement : win?.HTMLInputElement;
        const prop = isChk ? "checked" : "value";
        const desc = ctor?.prototype ? Object.getOwnPropertyDescriptor(ctor.prototype, prop) : null;
        const prev = isChk ? Boolean(el.checked) : String(el.value ?? "");
        let next = rawVal;
        if (isChk) next = typeof rawVal === "boolean" ? rawVal : /^(true|1|yes|on)$/i.test(String(rawVal ?? ""));
        else if (tag === "select") {
          const s = String(rawVal ?? ""), list = Array.from(el.options || []);
          let m = list.find((o) => String(o.value ?? "") === s);
          if (!m) { const low = s.trim().toLowerCase(); m = list.find((o) => String(o.value ?? "").trim().toLowerCase() === low || String(o.textContent ?? o.label ?? "").trim().toLowerCase() === low); }
          if (list.length > 0 && !m) return { ok: false, reason: "option_not_found" };
          next = m ? String(m.value ?? "") : s;
        } else next = rawVal === null || rawVal === undefined ? "" : String(rawVal);
        if (desc && typeof desc.set === "function") desc.set.call(el, next);
        else el[prop] = next;
        if (el._valueTracker?.setValue) el._valueTracker.setValue(isChk ? String(prev) : prev);
        const Ev = win?.Event || globalThis.Event;
        if (el.dispatchEvent && Ev) for (const t of ["input", "change", "blur"]) el.dispatchEvent(new Ev(t, { bubbles: true }));
        return { ok: true, appliedValue: next };
      };
      const store = (win[storeKey] = Array.isArray(win[storeKey]) ? win[storeKey] : []);
      if (req?.action === "undo") {
        const batch = req.undoBatch || (store.length > 0 ? store.pop() : null);
        if (!batch || !Array.isArray(batch.entries) || batch.entries.length === 0) return { ok: false, restoredCount: 0, failedCount: 0, remainingBatches: store.length, reason: "no_undo_snapshot" };
        let restoredCount = 0, failedCount = 0;
        for (let i = batch.entries.length - 1; i >= 0; i -= 1) {
          const sn = batch.entries[i], el = findEl(sn);
          if (!el || checkBlocked(el, sn)) { failedCount += 1; continue; }
          const r = applyVal(el, sn.tag === "input" && (sn.type === "checkbox" || sn.type === "radio") ? sn.prevChecked : sn.prevValue);
          if (r.ok) restoredCount += 1; else failedCount += 1;
        }
        return { ok: restoredCount > 0 || failedCount === 0, restoredCount, failedCount, remainingBatches: store.length };
      }
      const results = [], snaps = [], counts = { filled: 0, copy_only: 0, blocked: 0, not_found: 0, error: 0 };
      for (const spec of Array.isArray(req?.fields) ? req.fields : []) {
        const fid = String(spec?.field_id || spec?.selector || ""), el = findEl(spec);
        if (!el) { results.push({ field_id: fid, selector: String(spec?.selector || ""), status: "not_found", reason: "control_not_found" }); counts.not_found += 1; continue; }
        const bReason = checkBlocked(el, spec);
        if (bReason) { results.push({ field_id: fid, selector: String(spec?.selector || ""), status: "blocked", reason: bReason }); counts.blocked += 1; continue; }
        const tag = String(el.tagName || "").toLowerCase(), role = String(el.getAttribute?.("role") || "").toLowerCase();
        const isCopy = spec?.copy_only === true || String(spec?.kind || "").toLowerCase() === "copy_only" || (tag !== "input" && tag !== "textarea" && tag !== "select" && (ariaRoles.has(role) || el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true"));
        if (isCopy) { results.push({ field_id: fid, selector: String(spec?.selector || ""), status: "copy_only", reason: "custom_aria_widget", value: spec?.value ?? "" }); counts.copy_only += 1; continue; }
        const type = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
        const snap = { field_id: fid, selector: String(spec?.selector || ""), tag, type, prevValue: String(el.value ?? ""), prevChecked: Boolean(el.checked) };
        const res = applyVal(el, spec?.value);
        if (!res.ok) { results.push({ field_id: fid, selector: snap.selector, status: "error", reason: res.reason }); counts.error += 1; }
        else { snaps.push(snap); results.push({ field_id: fid, selector: snap.selector, status: "filled", appliedValue: res.appliedValue, snapshot: snap }); counts.filled += 1; }
      }
      if (snaps.length > 0) { store.push({ ts: Date.now(), entries: snaps }); while (store.length > 20) store.shift(); }
      return { ok: true, counts, results, undoAvailable: store.length > 0 };
    };
  }
}
