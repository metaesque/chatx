/** On-demand external web form scraper with budget extraction and security filtering. */
export class PortalFormScraper {
  static ASSIST_ATTR = "data-wmc-form-assist";
  static MAX_FIELDS = 120;
  static SKIP_INPUT_TYPES = Object.freeze([
    "hidden",
    "password",
    "submit",
    "button",
    "reset",
    "image",
    "file",
  ]);
  static ARIA_ROLES = Object.freeze([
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
  static CHAR_LIMIT_RE =
    /(?:max(?:imum)?|up to|limit(?: of)?)\s*([0-9,]+)\s*(?:chars?|characters?)|([0-9,]+)\s*(?:chars?|characters?)\s*(?:max|maximum|limit)|\(\s*[0-9,]+\s*\/\s*([0-9,]+)\s*(?:chars?|characters?)\s*\)/i;
  static WORD_LIMIT_RE =
    /(?:max(?:imum)?|up to|limit(?: of)?)\s*([0-9,]+)\s*words?|([0-9,]+)[-\s]*words?\s*(?:max|maximum|limit)|\(\s*[0-9,]+\s*\/\s*([0-9,]+)\s*words?\s*\)/i;

  /** Returns true when rawText indicates a password, payment, MFA, or CSRF field. */
  static isSensitiveKey(rawText = "") {
    const clean = String(rawText || "").trim();
    return Boolean(clean && PortalFormScraper.SENSITIVE_KEY_RE.test(clean));
  }

  /** Returns true when el lies inside an isolated ChelaX Form Assist overlay. */
  static isInsideAssistOverlay(el) {
    if (!el) return false;
    if (typeof el.closest === "function") {
      if (el.closest(`[${PortalFormScraper.ASSIST_ATTR}="1"]`)) return true;
    }
    let cur = el;
    while (cur) {
      if (typeof cur.getAttribute === "function" && cur.getAttribute(PortalFormScraper.ASSIST_ATTR) === "1") {
        return true;
      }
      cur = cur.parentElement || null;
    }
    return false;
  }

  /** Returns true when el is visible, enabled, and not hidden by ARIA or CSS. */
  static isControlVisible(el, win = null) {
    if (!el || el.disabled || el.hidden) return false;
    if (typeof el.getAttribute === "function") {
      if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("aria-disabled") === "true") {
        return false;
      }
      const styleAttr = String(el.getAttribute("style") || "");
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return false;
    }
    const styleFn = win?.getComputedStyle || globalThis.getComputedStyle;
    if (typeof styleFn === "function") {
      try {
        const cs = styleFn(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) {
          return false;
        }
      } catch {
        // Ignore non-DOM mock elements.
      }
    }
    if (typeof el.getBoundingClientRect === "function") {
      const r = el.getBoundingClientRect();
      if (r && Number(r.width) === 0 && Number(r.height) === 0) return false;
    }
    return true;
  }

  /** Extracts optional max_chars and max_words limits from attributes and hint text. */
  static extractBudgets(el, labelText = "", hintText = "") {
    const out = {};
    const attrMax = Number(el?.getAttribute?.("maxlength") ?? el?.maxLength);
    if (Number.isFinite(attrMax) && attrMax > 0 && attrMax < 1000000) {
      out.max_chars = Math.trunc(attrMax);
    }
    const combined = `${labelText || ""} ${hintText || ""}`.trim();
    if (!out.max_chars) {
      const mChar = combined.match(PortalFormScraper.CHAR_LIMIT_RE);
      const rawChar = mChar && (mChar[1] || mChar[2] || mChar[3]);
      const parsedChar = rawChar ? Number(rawChar.replace(/,/g, "")) : NaN;
      if (Number.isFinite(parsedChar) && parsedChar > 0) out.max_chars = Math.trunc(parsedChar);
    }
    const mWord = combined.match(PortalFormScraper.WORD_LIMIT_RE);
    const rawWord = mWord && (mWord[1] || mWord[2] || mWord[3]);
    const parsedWord = rawWord ? Number(rawWord.replace(/,/g, "")) : NaN;
    if (Number.isFinite(parsedWord) && parsedWord > 0) out.max_words = Math.trunc(parsedWord);
    return out;
  }

  /** Resolves human-readable label and helper text for a form control or ARIA widget. */
  static resolveLabel(el, doc = null) {
    const clean = (val) => String(val || "").replace(/\s+/g, " ").trim();
    const getAttr = (k) => (typeof el?.getAttribute === "function" ? clean(el.getAttribute(k)) : "");
    const parts = [];
    const ariaLabel = getAttr("aria-label");
    if (ariaLabel) parts.push(ariaLabel);
    const labelledBy = getAttr("aria-labelledby");
    if (labelledBy && doc?.getElementById) {
      const txt = labelledBy.split(/\s+/).map((id) => clean(doc.getElementById(id)?.textContent)).filter(Boolean).join(" ");
      if (txt) parts.push(txt);
    }
    const id = clean(el?.id || getAttr("id"));
    if (id && doc?.querySelector) {
      const esc = id.replace(/["\\]/g, "\\$&");
      const forLbl = doc.querySelector(`label[for="${esc}"]`);
      if (forLbl) parts.push(clean(forLbl.textContent));
    }
    const wrapLbl = typeof el?.closest === "function" ? el.closest("label") : null;
    if (wrapLbl) parts.push(clean(wrapLbl.textContent));
    const fs = typeof el?.closest === "function" ? el.closest("fieldset") : null;
    const legend = fs?.querySelector?.("legend");
    const legendTxt = legend ? clean(legend.textContent) : "";
    const placeholder = clean(el?.placeholder || getAttr("placeholder"));
    const prevHeading = el?.previousElementSibling && /^H[1-6]$/.test(String(el.previousElementSibling.tagName || "").toUpperCase())
      ? clean(el.previousElementSibling.textContent) : "";
    const label = parts.find(Boolean) || legendTxt || placeholder || prevHeading || clean(el?.name || getAttr("name")) || id;
    const descBy = getAttr("aria-describedby");
    let hint = "";
    if (descBy && doc?.getElementById) {
      hint = descBy.split(/\s+/).map((did) => clean(doc.getElementById(did)?.textContent)).filter(Boolean).join(" ");
    }
    if (!hint && legendTxt && legendTxt !== label) hint = legendTxt;
    return { label, hint };
  }

  /** Builds a deterministic CSS selector and stable field_id for a scraped control. */
  static buildSelector(el, index = 0) {
    const escAttr = (val) => String(val || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const tag = String(el?.tagName || "input").toLowerCase();
    const id = String(el?.id || el?.getAttribute?.("id") || "").trim();
    const name = String(el?.name || el?.getAttribute?.("name") || "").trim();
    const type = String(el?.type || el?.getAttribute?.("type") || "").toLowerCase();
    const role = String(el?.getAttribute?.("role") || "").toLowerCase();
    const aria = String(el?.getAttribute?.("aria-label") || "").trim();
    const slug = (raw) =>
      String(raw || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 48);
    if (id) {
      const sel = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) ? `#${id}` : `[id="${escAttr(id)}"]`;
      return { field_id: slug(id) || `field_${index}`, selector: sel };
    }
    if (name && type === "radio") {
      const val = String(el?.value ?? el?.getAttribute?.("value") ?? "");
      return {
        field_id: slug(`${name}_${val}`) || `radio_${index}`,
        selector: `${tag}[name="${escAttr(name)}"][value="${escAttr(val)}"]`,
      };
    }
    if (name) {
      return {
        field_id: slug(name) || `field_${index}`,
        selector: `${tag}[name="${escAttr(name)}"]`,
      };
    }
    if (role && aria) {
      return {
        field_id: slug(`${role}_${aria}`) || `aria_${index}`,
        selector: `[role="${escAttr(role)}"][aria-label="${escAttr(aria)}"]`,
      };
    }
    return {
      field_id: slug(aria || `${tag}_${index}`) || `field_${index}`,
      selector: `${tag}[data-wmc-field-idx="${index}"]`,
    };
  }

  /** Scrapes safe visible form fields and ARIA widgets from doc into a structured payload. */
  static scrapeDocument(doc = globalThis.document, opts = {}) {
    if (!doc || typeof doc.querySelectorAll !== "function") {
      return { ok: false, error: "Document missing querySelectorAll.", fields: [] };
    }
    const maxFields = Math.max(1, Math.min(250, Number(opts.maxFields) || PortalFormScraper.MAX_FIELDS));
    const skipTypes = new Set(PortalFormScraper.SKIP_INPUT_TYPES);
    const ariaSet = new Set(PortalFormScraper.ARIA_ROLES);
    const nodes = Array.from(
      doc.querySelectorAll(
        'input, textarea, select, [role="combobox"], [role="listbox"], [role="textbox"], [role="spinbutton"], [role="slider"], [contenteditable="true"]'
      )
    );
    const fields = [];
    const usedIds = new Set();
    let skippedSensitive = 0;
    let skippedHidden = 0;
    for (let i = 0; i < nodes.length && fields.length < maxFields; i += 1) {
      const el = nodes[i];
      if (PortalFormScraper.isInsideAssistOverlay(el)) continue;
      const tag = String(el.tagName || "").toLowerCase();
      const rawType = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
      const role = String(el.getAttribute?.("role") || "").toLowerCase();
      const editable = el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true";
      if (tag === "input" && skipTypes.has(rawType)) {
        if (rawType === "password" || rawType === "hidden") skippedSensitive += 1;
        continue;
      }
      if (!PortalFormScraper.isControlVisible(el, opts.win || null)) {
        skippedHidden += 1;
        continue;
      }
      const { label, hint } = PortalFormScraper.resolveLabel(el, doc);
      const keyProbe = `${el.id || ""} ${el.name || ""} ${label} ${el.getAttribute?.("autocomplete") || ""}`;
      if (PortalFormScraper.isSensitiveKey(keyProbe)) {
        skippedSensitive += 1;
        continue;
      }
      const isAria = (tag !== "input" && tag !== "textarea" && tag !== "select") && (ariaSet.has(role) || editable);
      const kind = isAria ? "copy_only" : tag === "textarea" ? "textarea" : tag === "select" ? "select" : rawType || "text";
      const { field_id: baseId, selector } = PortalFormScraper.buildSelector(el, i);
      let fieldId = baseId;
      for (let n = 2; usedIds.has(fieldId); n += 1) fieldId = `${baseId}_${n}`;
      usedIds.add(fieldId);
      const budgets = PortalFormScraper.extractBudgets(el, label, hint);
      const entry = {
        field_id: fieldId,
        selector,
        tag,
        kind,
        label: label || fieldId,
        copy_only: isAria,
        required: Boolean(el.required || el.getAttribute?.("aria-required") === "true"),
        value: rawType === "checkbox" || rawType === "radio" ? Boolean(el.checked) : String(el.value ?? el.textContent ?? "").slice(0, 500),
        ...budgets,
      };
      if (hint) entry.hint = hint.slice(0, 240);
      if (tag === "select" && el.options) {
        entry.options = Array.from(el.options).slice(0, 80).map((o) => ({
          value: String(o.value ?? ""),
          label: String(o.textContent ?? o.label ?? "").trim(),
        }));
      }
      if (rawType === "radio") entry.radio_value = String(el.value ?? el.getAttribute?.("value") ?? "");
      fields.push(entry);
    }
    return {
      ok: true,
      schema_version: 1,
      url: String(doc.location?.href || opts.url || ""),
      title: String(doc.title || ""),
      total_fields: fields.length,
      skipped_sensitive: skippedSensitive,
      skipped_hidden: skippedHidden,
      fields,
    };
  }

  /** Returns a zero-closure runner function safe for MV3 chrome.scripting.executeScript. */
  static getInjectedScraperFn() {
    return function scrapePortalFormInjected(opts = {}, docOverride = null) {
      const doc = docOverride || document;
      const maxFields = Math.max(1, Math.min(250, Number(opts?.maxFields) || 120));
      const skipTypes = new Set(["hidden", "password", "submit", "button", "reset", "image", "file"]);
      const ariaRoles = new Set(["combobox", "listbox", "textbox", "spinbutton", "slider"]);
      const sensRe = /(?:^|[^a-z0-9])(password|passwd|pwd|passcode|secret|cvv|cvc|card[_-]?num(?:ber)?|credit[_-]?card|cc[_-]?num|payment|iban|routing[_-]?num(?:ber)?|bank[_-]?account|ssn|sin|tax[_-]?id|otp|mfa|totp|2fa|two[_-]?factor|auth[_-]?code|csrf|xsrf|viewstate|__viewstate|requestverificationtoken|verification[_-]?token|captcha|bearer|api[_-]?key)(?:$|[^a-z0-9])/i;
      const charRe = /(?:max(?:imum)?|up to|limit(?: of)?)\s*([0-9,]+)\s*(?:chars?|characters?)|([0-9,]+)\s*(?:chars?|characters?)\s*(?:max|maximum|limit)|\(\s*[0-9,]+\s*\/\s*([0-9,]+)\s*(?:chars?|characters?)\s*\)/i;
      const wordRe = /(?:max(?:imum)?|up to|limit(?: of)?)\s*([0-9,]+)\s*words?|([0-9,]+)[-\s]*words?\s*(?:max|maximum|limit)|\(\s*[0-9,]+\s*\/\s*([0-9,]+)\s*words?\s*\)/i;
      const clean = (v) => String(v || "").replace(/\s+/g, " ").trim();
      const escAttr = (v) => String(v || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const slug = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
      const isAssist = (el) => {
        if (typeof el.closest === "function" && el.closest('[data-wmc-form-assist="1"]')) return true;
        for (let c = el; c; c = c.parentElement || null) {
          if (c.getAttribute?.("data-wmc-form-assist") === "1") return true;
        }
        return false;
      };
      const isVisible = (el) => {
        if (el.disabled || el.hidden) return false;
        if (el.getAttribute?.("aria-hidden") === "true" || el.getAttribute?.("aria-disabled") === "true") return false;
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(String(el.getAttribute?.("style") || ""))) return false;
        if (typeof getComputedStyle === "function") {
          try {
            const cs = getComputedStyle(el);
            if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) return false;
          } catch {}
        }
        if (typeof el.getBoundingClientRect === "function") {
          const r = el.getBoundingClientRect();
          if (r && Number(r.width) === 0 && Number(r.height) === 0) return false;
        }
        return true;
      };
      const nodes = Array.from(doc.querySelectorAll('input, textarea, select, [role="combobox"], [role="listbox"], [role="textbox"], [role="spinbutton"], [role="slider"], [contenteditable="true"]'));
      const fields = [], usedIds = new Set();
      let skippedSensitive = 0, skippedHidden = 0;
      for (let i = 0; i < nodes.length && fields.length < maxFields; i += 1) {
        const el = nodes[i];
        if (isAssist(el)) continue;
        const tag = String(el.tagName || "").toLowerCase();
        const rawType = String(el.type || el.getAttribute?.("type") || "").toLowerCase();
        const role = String(el.getAttribute?.("role") || "").toLowerCase();
        const editable = el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true";
        if (tag === "input" && skipTypes.has(rawType)) {
          if (rawType === "password" || rawType === "hidden") skippedSensitive += 1;
          continue;
        }
        if (!isVisible(el)) { skippedHidden += 1; continue; }
        const id = clean(el.id || el.getAttribute?.("id"));
        const name = clean(el.name || el.getAttribute?.("name"));
        const aria = clean(el.getAttribute?.("aria-label"));
        const lby = clean(el.getAttribute?.("aria-labelledby"));
        const lbyTxt = lby && doc.getElementById ? lby.split(/\s+/).map((x) => clean(doc.getElementById(x)?.textContent)).filter(Boolean).join(" ") : "";
        const forLbl = id && doc.querySelector ? doc.querySelector(`label[for="${escAttr(id)}"]`) : null;
        const wrapLbl = typeof el.closest === "function" ? el.closest("label") : null;
        const fsLeg = typeof el.closest === "function" ? el.closest("fieldset")?.querySelector?.("legend") : null;
        const prevH = el.previousElementSibling && /^H[1-6]$/.test(String(el.previousElementSibling.tagName || "").toUpperCase()) ? clean(el.previousElementSibling.textContent) : "";
        const label = aria || lbyTxt || clean(forLbl?.textContent) || clean(wrapLbl?.textContent) || clean(fsLeg?.textContent) || clean(el.placeholder || el.getAttribute?.("placeholder")) || prevH || name || id;
        const dby = clean(el.getAttribute?.("aria-describedby"));
        const hint = dby && doc.getElementById ? dby.split(/\s+/).map((x) => clean(doc.getElementById(x)?.textContent)).filter(Boolean).join(" ") : "";
        if (sensRe.test(`${id} ${name} ${label} ${el.getAttribute?.("autocomplete") || ""}`)) { skippedSensitive += 1; continue; }
        const isAria = tag !== "input" && tag !== "textarea" && tag !== "select" && (ariaRoles.has(role) || editable);
        const kind = isAria ? "copy_only" : tag === "textarea" ? "textarea" : tag === "select" ? "select" : rawType || "text";
        let baseId = slug(id || name || (role && aria ? `${role}_${aria}` : aria || `${tag}_${i}`)) || `field_${i}`;
        let selector = id ? (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id) ? `#${id}` : `[id="${escAttr(id)}"]`) : name && rawType === "radio" ? `${tag}[name="${escAttr(name)}"][value="${escAttr(el.value)}"]` : name ? `${tag}[name="${escAttr(name)}"]` : role && aria ? `[role="${escAttr(role)}"][aria-label="${escAttr(aria)}"]` : `${tag}[data-wmc-field-idx="${i}"]`;
        let fieldId = baseId;
        for (let n = 2; usedIds.has(fieldId); n += 1) fieldId = `${baseId}_${n}`;
        usedIds.add(fieldId);
        const entry = { field_id: fieldId, selector, tag, kind, label: label || fieldId, copy_only: isAria, required: Boolean(el.required || el.getAttribute?.("aria-required") === "true"), value: rawType === "checkbox" || rawType === "radio" ? Boolean(el.checked) : String(el.value ?? el.textContent ?? "").slice(0, 500) };
        const ml = Number(el.getAttribute?.("maxlength") ?? el.maxLength);
        const combo = `${label} ${hint}`;
        const mc = combo.match(charRe), mw = combo.match(wordRe);
        if (Number.isFinite(ml) && ml > 0 && ml < 1000000) entry.max_chars = Math.trunc(ml);
        else if (mc) { const v = Number((mc[1] || mc[2] || mc[3]).replace(/,/g, "")); if (v > 0) entry.max_chars = Math.trunc(v); }
        if (mw) { const v = Number((mw[1] || mw[2] || mw[3]).replace(/,/g, "")); if (v > 0) entry.max_words = Math.trunc(v); }
        if (hint) entry.hint = hint.slice(0, 240);
        if (tag === "select" && el.options) entry.options = Array.from(el.options).slice(0, 80).map((o) => ({ value: String(o.value ?? ""), label: clean(o.textContent ?? o.label) }));
        if (rawType === "radio") entry.radio_value = String(el.value ?? el.getAttribute?.("value") ?? "");
        fields.push(entry);
      }
      return { ok: true, schema_version: 1, url: String(doc.location?.href || opts?.url || ""), title: String(doc.title || ""), total_fields: fields.length, skipped_sensitive: skippedSensitive, skipped_hidden: skippedHidden, fields };
    };
  }
}
