import { ComposerDomStamper } from "./ComposerDomStamper.js";
import { GemxConfig } from "./GemxConfig.js";
import { HodoBridgeClient } from "./HodoBridgeClient.js";

const PICKLIST_STYLES = [
  ".gx-pl-wrap { display: flex; flex-direction: column; gap: 8px; }",
  ".gx-pl-bar { display: flex; gap: 6px; align-items: center; }",
  ".gx-pl-search { flex: 1; padding: 5px 8px; border-radius: 5px; border: 1px solid rgba(148,163,184,0.35); background: rgba(15,23,42,0.85); color: #e2e8f0; font-size: 11.5px; }",
  ".gx-pl-status { font-size: 11px; color: #94a3b8; }",
  ".gx-pl-status.err { color: #fca5a5; }",
  ".gx-pl-list { display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow-y: auto; }",
  ".gx-pl-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 7px 9px; border-radius: 6px; border: 1px solid rgba(148,163,184,0.22); background: rgba(30,41,59,0.58); }",
  ".gx-pl-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }",
  ".gx-pl-title { font-size: 12px; font-weight: 600; color: #f8fafc; }",
  ".gx-pl-slug { font-size: 10.5px; color: #93c5fd; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }",
  ".gx-pl-summary { font-size: 11px; color: #cbd5e1; }",
].join("\n");

/** Manages the searchable HUD Insert Named Prompt picklist backed by GET /prompts-catalog. */
export class PromptPicklistController {
  /** Initializes DOM handles, bridge/injector seams, and cached catalog state. */
  constructor(opts = {}) {
    this.doc = opts.doc || globalThis.document || null;
    this.shadowRoot = opts.shadowRoot || null;
    this.bridge = opts.bridge || null;
    this.injector = opts.injector || null;
    this.runtimeMessenger =
      typeof opts.runtimeMessenger === "function"
        ? opts.runtimeMessenger
        : typeof opts.bridge?.runtimeMessenger === "function"
        ? opts.bridge.runtimeMessenger
        : null;
    this.fetchFn = typeof opts.fetchFn === "function" ? opts.fetchFn : globalThis.fetch;
    this.fetchCatalogFn = typeof opts.fetchCatalogFn === "function" ? opts.fetchCatalogFn : null;
    this.baseUrl = String(
      opts.baseUrl || opts.bridge?.baseUrl || GemxConfig.BRIDGE?.DEFAULT_URL || "http://127.0.0.1:8766"
    );
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.onInserted = typeof opts.onInserted === "function" ? opts.onInserted : null;
    this.templates = Array.isArray(opts.templates) ? opts.templates.slice() : [];
    this.query = "";
    this._loaded = this.templates.length > 0;
    this._loading = false;
    this._error = "";
    this._insertingSlug = "";
    this._stylesMounted = false;
  }

  /** Returns Shadow-DOM CSS rules for the searchable Insert Prompt drawer picklist. */
  static getStyles() {
    return PICKLIST_STYLES;
  }

  /** Filters catalog templates case-insensitively across slug, title, and summary. */
  static filterTemplates(templates = [], query = "") {
    const list = Array.isArray(templates) ? templates : [];
    const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return list.slice();
    return list.filter((tpl) => {
      const hay = [tpl?.slug, tpl?.title, tpl?.summary, tpl?.name, tpl?.rel_path]
        .map((v) => String(v || "").toLowerCase())
        .join(" ");
      return tokens.every((tok) => hay.includes(tok));
    });
  }

  /** Mounts picklist Shadow-DOM CSS rules idempotently onto shadowRoot. */
  mountStyles(shadowRoot = this.shadowRoot) {
    if (shadowRoot) this.shadowRoot = shadowRoot;
    if (
      !this.shadowRoot ||
      this._stylesMounted ||
      !this.doc ||
      typeof this.doc.createElement !== "function" ||
      typeof this.shadowRoot.appendChild !== "function"
    ) {
      return false;
    }
    const styleEl = this.doc.createElement("style");
    styleEl.textContent = PromptPicklistController.getStyles();
    this.shadowRoot.appendChild(styleEl);
    this._stylesMounted = true;
    return true;
  }

  /** Fetches prompt catalog entries from GET /prompts-catalog with optional query params. */
  async fetchCatalog(opts = {}) {
    const params = [];
    if (opts.slug) params.push("slug=" + encodeURIComponent(String(opts.slug)));
    if (opts.prefix) params.push("prefix=" + encodeURIComponent(String(opts.prefix)));
    if (opts.q) params.push("q=" + encodeURIComponent(String(opts.q)));
    if (opts.includeBody) params.push("include_body=1");
    const route = "/prompts-catalog" + (params.length > 0 ? "?" + params.join("&") : "");

    if (!opts.slug) {
      this._loading = true;
      this._error = "";
    }
    try {
      const res = await this._requestCatalogRoute(route);
      if (!res.ok) {
        const msg = String(res.error || "Failed to load /prompts-catalog.");
        if (!opts.slug) this._error = msg;
        return { ok: false, templates: [], error: msg };
      }
      const rows = Array.isArray(res.data?.templates) ? res.data.templates : [];
      if (!opts.slug && !opts.q && !opts.prefix) {
        this.templates = rows.slice();
        this._loaded = true;
      }
      return { ok: true, count: rows.length, templates: rows };
    } catch (err) {
      const msg = String(err?.message || err || "Failed to fetch /prompts-catalog.");
      if (!opts.slug) this._error = msg;
      return { ok: false, templates: [], error: msg };
    } finally {
      if (!opts.slug) this._loading = false;
    }
  }

  /** Resolves full Markdown body for slug from cache or GET /prompts-catalog?slug=... */
  async fetchTemplateBody(slug) {
    const cleanSlug = String(slug || "").trim();
    if (!cleanSlug) return { ok: false, body: "", error: "Prompt slug is empty." };
    const cached = this.templates.find(
      (t) => String(t?.slug || "").toLowerCase() === cleanSlug.toLowerCase()
    );
    if (cached && typeof cached.body === "string" && cached.body.trim()) {
      return { ok: true, body: cached.body, template: cached };
    }
    const res = await this.fetchCatalog({ slug: cleanSlug, includeBody: true });
    if (!res.ok) return { ok: false, body: "", error: res.error || "Catalog fetch failed." };
    const found = res.templates[0] || null;
    if (!found || typeof found.body !== "string" || !found.body.trim()) {
      return { ok: false, body: "", error: "Prompt body not found for " + cleanSlug + "." };
    }
    if (cached) cached.body = found.body;
    return { ok: true, body: found.body, template: found };
  }

  /** Inserts the named prompt template unsent into Gemini's composer without auto-sending. */
  async insertPromptBySlug(slug, opts = {}) {
    const cleanSlug = String(slug || "").trim();
    this._insertingSlug = cleanSlug;
    try {
      const bodyRes = await this.fetchTemplateBody(cleanSlug);
      if (!bodyRes.ok) {
        this.onNotify?.(bodyRes.error, true);
        return { ok: false, slug: cleanSlug, inserted: false, sent: false, error: bodyRes.error };
      }
      const bodyText = bodyRes.body;
      let inserted = false;
      let method = "";
      let stageErr = "";
      if (typeof this.injector?.stageRetryPromptInComposer === "function") {
        try {
          const st = await this.injector.stageRetryPromptInComposer(bodyText, {
            replaceDraft: Boolean(opts.replaceDraft),
          });
          if (st?.ok !== false) {
            inserted = true;
            method = "injector";
          }
        } catch (err) {
          stageErr = String(err?.message || err);
        }
      }
      if (!inserted && this.doc) {
        const domRes = ComposerDomStamper.replaceStagedComposerDom(this.doc, bodyText);
        if (domRes?.replaced) {
          inserted = true;
          method = "composer_dom";
        }
      }
      if (!inserted) {
        const errText = stageErr || "Composer editor unavailable to insert prompt.";
        this.onNotify?.(errText, true);
        return { ok: false, slug: cleanSlug, inserted: false, sent: false, error: errText };
      }
      this.onNotify?.("Inserted prompt '" + cleanSlug + "' into composer (unsent).", false);
      this.onInserted?.({ slug: cleanSlug, method, sent: false });
      return { ok: true, slug: cleanSlug, inserted: true, sent: false, method };
    } finally {
      if (this._insertingSlug === cleanSlug) this._insertingSlug = "";
    }
  }

  /** Renders the searchable Insert Named Prompt picklist inside the GemX inspector drawer. */
  renderDrawer(drawerTitleEl, drawerBodyEl, opts = {}) {
    if (!this.doc || typeof this.doc.createElement !== "function" || !drawerBodyEl) return null;
    this.mountStyles(opts.shadowRoot || this.shadowRoot);
    if (drawerTitleEl) drawerTitleEl.textContent = "Insert Named Prompt";

    const wrap = this.doc.createElement("div");
    wrap.className = "gx-pl-wrap";
    wrap.id = "gxPromptPicklist";

    const bar = this.doc.createElement("div");
    bar.className = "gx-pl-bar";
    const search = this.doc.createElement("input");
    search.type = "search";
    search.id = "gxPromptSearch";
    search.className = "gx-pl-search";
    search.placeholder = "Filter prompts by slug, title, or summary...";
    search.value = this.query;

    const btnRefresh = this.doc.createElement("button");
    btnRefresh.type = "button";
    btnRefresh.id = "gxPromptRefresh";
    btnRefresh.className = "gx-btn";
    btnRefresh.textContent = "Refresh";

    const statusEl = this.doc.createElement("div");
    statusEl.className = "gx-pl-status";
    statusEl.id = "gxPromptStatus";

    const listEl = this.doc.createElement("div");
    listEl.className = "gx-pl-list";
    listEl.id = "gxPromptList";

    search.addEventListener("input", () => {
      this.query = String(search.value || "");
      this._renderTemplateRows(listEl, statusEl);
    });
    btnRefresh.addEventListener("click", () => {
      this._loaded = false;
      this._loadAndRefresh(listEl, statusEl);
    });

    bar.appendChild(search);
    bar.appendChild(btnRefresh);
    wrap.appendChild(bar);
    wrap.appendChild(statusEl);
    wrap.appendChild(listEl);
    drawerBodyEl.appendChild(wrap);

    this._renderTemplateRows(listEl, statusEl);
    if (!this._loaded && !this._loading && opts.autoLoad !== false) {
      this._loadAndRefresh(listEl, statusEl);
    }
    return { wrap, search, btnRefresh, statusEl, listEl };
  }

  async _loadAndRefresh(listEl, statusEl) {
    statusEl.textContent = "Loading /prompts-catalog...";
    statusEl.className = "gx-pl-status";
    await this.fetchCatalog();
    this._renderTemplateRows(listEl, statusEl);
  }

  async _requestCatalogRoute(route) {
    if (this.fetchCatalogFn) {
      const raw = await this.fetchCatalogFn(route);
      if (!raw || raw.ok === false) {
        return { ok: false, error: raw?.error || "Catalog callback failed." };
      }
      return { ok: true, data: raw.data && typeof raw.data === "object" ? raw.data : raw };
    }
    if (this.runtimeMessenger) {
      const res = await this.runtimeMessenger({
        type: GemxConfig.MSG?.BRIDGE_REQUEST || "GEMX_BRIDGE_REQUEST",
        method: "GET",
        route,
        baseUrl: this.baseUrl,
      });
      if (!res || res.ok === false) {
        return { ok: false, error: res?.error || "Bridge relay failed for " + route };
      }
      return { ok: true, data: res.data && typeof res.data === "object" ? res.data : res };
    }
    const res = await HodoBridgeClient.performHttpRequest({
      baseUrl: this.baseUrl,
      method: "GET",
      route,
      fetchFn: this.fetchFn,
    });
    if (!res?.ok) return { ok: false, error: res?.error || "HTTP request failed for " + route };
    return { ok: true, data: res.data && typeof res.data === "object" ? res.data : res };
  }

  _renderTemplateRows(listEl, statusEl) {
    listEl.innerHTML = "";
    if (Array.isArray(listEl.children)) listEl.children.length = 0;

    if (this._loading) {
      statusEl.textContent = "Loading /prompts-catalog...";
      statusEl.className = "gx-pl-status";
      return;
    }
    if (this._error) {
      statusEl.textContent = "Catalog error: " + this._error;
      statusEl.className = "gx-pl-status err";
      return;
    }
    const matches = PromptPicklistController.filterTemplates(this.templates, this.query);
    statusEl.className = "gx-pl-status";
    statusEl.textContent =
      matches.length + " of " + this.templates.length + " prompt(s) shown (inserts unsent).";
    if (matches.length === 0) return;

    for (const tpl of matches) {
      const row = this.doc.createElement("div");
      row.className = "gx-pl-row";
      row.setAttribute?.("data-prompt-slug", String(tpl.slug || ""));

      const meta = this.doc.createElement("div");
      meta.className = "gx-pl-meta";
      const titleEl = this.doc.createElement("div");
      titleEl.className = "gx-pl-title";
      titleEl.textContent = String(tpl.title || tpl.slug || "Untitled");
      const slugEl = this.doc.createElement("div");
      slugEl.className = "gx-pl-slug";
      slugEl.textContent = String(tpl.slug || "");
      meta.appendChild(titleEl);
      meta.appendChild(slugEl);
      if (tpl.summary) {
        const sumEl = this.doc.createElement("div");
        sumEl.className = "gx-pl-summary";
        sumEl.textContent = String(tpl.summary);
        meta.appendChild(sumEl);
      }

      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "gx-btn ok";
      btn.textContent = "Insert";
      btn.setAttribute?.("data-insert-slug", String(tpl.slug || ""));
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "Inserting...";
        try {
          await this.insertPromptBySlug(tpl.slug);
        } finally {
          btn.disabled = false;
          btn.textContent = "Insert";
        }
      });

      row.appendChild(meta);
      row.appendChild(btn);
      listEl.appendChild(row);
    }
  }
}
