/**
 * Queue-only Mode B [EXEC] workbench card controller for GemX.
 */

const FENCE_RE = new RegExp("^\\s*(\\x60{3,6}|~{3,6})(.*)$");
const OUTER_OPEN_RE = new RegExp("^\\x60{5,}");
const OUTER_CLOSE_RE = new RegExp("^\\x60{5,}\\s*$");

/** Coordinates strictly queue-only Mode B [EXEC] workbench cards via POST /exec-queue. */
export class ExecCardController {
  static QUEUE_BTN_LABEL = "📥 Queue in hodo-serve";
  static AUTO_SEND_LABEL = "Auto-send after host approval";

  /** Initializes bridge, runtime messenger, notification callback, and per-card state map. */
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.runtimeMessenger = opts.runtimeMessenger || null;
    this.onNotify = typeof opts.onNotify === "function" ? opts.onNotify : null;
    this.getPathScope = typeof opts.getPathScope === "function" ? opts.getPathScope : null;
    this.cardStates = new Map();
  }

  /** Hardcoded false: Mode B [EXEC] blocks MUST NEVER auto-execute under any mode. */
  shouldAutoEvaluateBlock(_turn, _block, _isLastTurn, _bridgeOnline, _compactedDetected) {
    return false;
  }

  /** Parses fence-safe [EXEC] ... [/EXEC] envelopes from a capture block into command specs. */
  static parseBlockExecInfo(block) {
    const rawText = String(block?.rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = rawText.split("\n");
    let start = 0, end = lines.length;
    while (start < end && !lines[start].trim()) start += 1;
    while (end > start && !lines[end - 1].trim()) end -= 1;
    if (
      end - start >= 2 &&
      OUTER_OPEN_RE.test(lines[start].trim()) &&
      OUTER_CLOSE_RE.test(lines[end - 1].trim())
    ) {
      start += 1;
      end -= 1;
    }
    const items = [];
    let fence = null, inExec = false, buf = [];
    for (let i = start; i < end; i += 1) {
      const ln = lines[i], m = FENCE_RE.exec(ln);
      if (m) {
        if (!fence) fence = { ch: m[1][0], len: m[1].length };
        else if (m[1][0] === fence.ch && m[1].length >= fence.len && !m[2].trim()) fence = null;
        if (inExec) buf.push(ln);
        continue;
      }
      if (fence) { if (inExec) buf.push(ln); continue; }
      const up = ln.trim().toUpperCase();
      if (!inExec && up === "[EXEC]") { inExec = true; buf = []; continue; }
      if (inExec && up === "[/EXEC]") {
        items.push(ExecCardController._parseSingleEnvelope(buf.join("\n")));
        inExec = false;
        buf = [];
        continue;
      }
      if (inExec) buf.push(ln);
    }
    const validItems = items.filter((it) => it.valid);
    return {
      hasExec: items.length > 0,
      valid: validItems.length > 0 && validItems.length === items.length && !inExec,
      items,
      first: validItems[0] || items[0] || null,
      error: inExec ? "Unclosed [EXEC] block." : items.find((it) => !it.valid)?.error || null,
    };
  }

  static _parseSingleEnvelope(rawBody) {
    const lines = String(rawBody || "").split("\n");
    let cwd = ".", title = "", idx = 0;
    const comments = [];
    while (idx < lines.length) {
      const s = lines[idx].trim();
      if (!s) { idx += 1; continue; }
      if (s.startsWith("#")) { comments.push(s.replace(/^#+\s*/, "").trim()); idx += 1; continue; }
      if (/^cwd\s*:/i.test(s)) { cwd = s.split(/:(.*)/s)[1].trim() || "."; idx += 1; continue; }
      if (/^title\s*:/i.test(s)) { title = s.split(/:(.*)/s)[1].trim(); idx += 1; continue; }
      break;
    }
    const command = lines.slice(idx).join("\n").trim();
    if (!command) return { valid: false, cwd, command: "", title, error: "Empty [EXEC] command." };
    return { valid: true, cwd, command, title: title || comments[0] || "", comment: comments.join(" | ") };
  }

  static _buildQueueSignature(cwd, mode, cmd) {
    return `${String(cwd || ".").trim()}\u0000${String(mode || "stage").trim()}\u0000${String(cmd || "").trim()}`;
  }

  /** Creates or updates mutable UI card state for a rendered Mode B [EXEC] block. */
  ensureCardState(block) {
    const key = String(block?.blockId || "exec-0");
    const info = ExecCardController.parseBlockExecInfo(block);
    const existing = this.cardStates.get(key);
    if (existing) {
      existing.valid = info.valid;
      existing.parseError = info.error;
      if (!existing.dirty && info.first && existing.status !== "QUEUED") {
        existing.cwd = info.first.cwd;
        existing.draftCommand = info.first.command;
      }
      return existing;
    }
    const state = {
      blockId: key,
      valid: info.valid,
      parseError: info.error,
      cwd: info.first?.cwd || ".",
      title: info.first?.title || "",
      draftCommand: info.first?.command || "",
      autoSend: false,
      dirty: false,
      busy: false,
      status: info.valid ? "IDLE" : "ERROR",
      selector: null,
      queuedItem: null,
      queuedSignature: null,
      badgeText: info.valid ? "Human-only [EXEC] - queue in gemclaw-serve" : info.error || "Invalid [EXEC]",
    };
    this.cardStates.set(key, state);
    return state;
  }

  /** Updates the user-edited command string on blockId's card state. */
  setDraftCommand(blockId, nextCmd) {
    const st = this.cardStates.get(String(blockId));
    if (!st) return null;
    st.draftCommand = String(nextCmd ?? "");
    st.dirty = true;
    return st;
  }

  /** Updates the Auto-send after host approval checkbox flag on blockId's card state. */
  setAutoSend(blockId, autoSend) {
    const st = this.cardStates.get(String(blockId));
    if (!st) return null;
    st.autoSend = Boolean(autoSend);
    return st;
  }

  /** Enqueues a human-clicked [EXEC] block in gemclaw-serve with repeat-click deduplication. */
  async enqueueInteractiveExec(block, opts = {}, onNotify = this.onNotify) {
    const state = this.ensureCardState(block);
    const notify = (m, isErr = false) => { if (typeof onNotify === "function" && m) onNotify(m, isErr); };
    const cmd = String(state.draftCommand || "").trim();
    if (!cmd) {
      state.status = "ERROR";
      state.badgeText = "Empty [EXEC] command.";
      notify(state.badgeText, true);
      return { ok: false, error: state.badgeText };
    }
    const mode =
      opts.mode === "send" || opts.shouldSend === true
        ? "send"
        : opts.mode === "stage"
          ? "stage"
          : state.autoSend
            ? "send"
            : "stage";
    const sig = ExecCardController._buildQueueSignature(state.cwd, mode, cmd);
    if (state.queuedSignature === sig && state.selector) {
      state.status = "QUEUED";
      state.badgeText = `Queued as ${state.selector} PENDING - approve via :run ${state.selector} in gemclaw-serve or Emacs`;
      return { ok: true, deduplicated: true, selector: state.selector, item: state.queuedItem };
    }
    if (state.busy) return { ok: false, duplicate: true, error: "[EXEC] enqueue already in flight." };
    if (!this.bridge || typeof this.bridge.execQueue !== "function") {
      state.status = "ERROR";
      state.badgeText = "gemclaw bridge unavailable - run make gemclaw-serve.";
      notify(state.badgeText, true);
      return { ok: false, offline: true, error: state.badgeText };
    }
    const chatScope = opts.chatScope || (this.getPathScope ? this.getPathScope() : null);
    state.busy = true;
    state.status = "QUEUEING";
    state.badgeText = `Queueing [EXEC] in gemclaw-serve (cwd=${state.cwd})...`;
    try {
      const res = await this.bridge.execQueue({
        action: "enqueue",
        command: cmd,
        cwd: state.cwd || ".",
        mode,
        chatScope,
      });
      const data = res?.data || {};
      if (!res?.ok) {
        state.status = "ERROR";
        state.badgeText = `EXEC error: ${res?.error || data.error || "bridge failure"}`;
        notify(state.badgeText, true);
        return { ok: false, error: state.badgeText };
      }
      const item = data.item || {};
      const sel = String(item.selector || (item.seq ? `#${item.seq}` : state.selector || "#1"));
      state.selector = sel;
      state.queuedItem = item;
      state.queuedSignature = sig;
      state.dirty = false;
      state.status = "QUEUED";
      state.badgeText = `Queued as ${sel} PENDING - approve via :run ${sel} in gemclaw-serve or Emacs`;
      notify(state.badgeText, false);
      return { ok: true, deduplicated: false, selector: sel, mode, ...data };
    } finally {
      state.busy = false;
    }
  }

  /** Backward-compatible queue-only alias delegating strictly to enqueueInteractiveExec. */
  async runInteractiveExec(block, opts = {}, onNotify = this.onNotify) {
    return await this.enqueueInteractiveExec(block, opts, onNotify);
  }

  /** Renders a compact queue-only [EXEC] workbench panel beneath bottomBar. */
  renderWorkbenchPanel(doc, block, bottomBar, onRefresh = null) {
    if (!doc || !bottomBar || typeof doc.createElement !== "function") return null;
    const state = this.ensureCardState(block);
    const panel = doc.createElement("div");
    panel.className = "wmc-gemx-exec-card";
    panel.setAttribute("data-gemx-injected", "1");
    panel.style.cssText = "margin:6px 0;padding:8px 10px;border:1px solid #475569;border-radius:6px;background:#0f172a;color:#e2e8f0;font:12px/1.4 monospace;";

    const hdr = doc.createElement("div");
    hdr.className = "gx-exec-header";
    hdr.textContent = `Human-Only [EXEC] (cwd: ${state.cwd}) — ${state.badgeText}`;
    hdr.style.cssText = "margin-bottom:6px;font-weight:600;color:#fbbf24;";
    panel.appendChild(hdr);

    const ta = doc.createElement("textarea");
    ta.rows = Math.min(6, Math.max(2, String(state.draftCommand || "").split("\n").length));
    ta.value = state.draftCommand;
    ta.style.cssText = "width:100%;box-sizing:border-box;background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:4px;padding:6px;font:12px/1.35 monospace;";
    ta.addEventListener?.("input", (e) => this.setDraftCommand(block.blockId, e?.target?.value ?? ta.value));
    panel.appendChild(ta);

    const row = doc.createElement("div");
    row.style.cssText = "display:flex;gap:10px;margin-top:6px;align-items:center;flex-wrap:wrap;";

    const curMode = state.autoSend ? "send" : "stage";
    const curSig = ExecCardController._buildQueueSignature(state.cwd, curMode, state.draftCommand);
    const qBtn = doc.createElement("button");
    qBtn.type = "button";
    qBtn.className = "gx-exec-queue";
    qBtn.textContent = ExecCardController.QUEUE_BTN_LABEL;
    qBtn.disabled = Boolean(state.busy || (state.status === "QUEUED" && state.queuedSignature === curSig));

    const autoWrap = doc.createElement("span");
    autoWrap.className = "gx-exec-autosend-wrap";
    autoWrap.style.cssText = "display:inline-flex;gap:6px;align-items:center;cursor:pointer;color:#cbd5e1;";

    const chk = doc.createElement("input");
    chk.type = "checkbox";
    chk.className = "gx-exec-autosend";
    chk.checked = Boolean(state.autoSend);
    chk.addEventListener?.("change", (e) => {
      const next = e?.target?.checked !== undefined ? Boolean(e.target.checked) : Boolean(chk.checked);
      chk.checked = next;
      this.setAutoSend(block.blockId, next);
      const nextSig = ExecCardController._buildQueueSignature(
        state.cwd,
        next ? "send" : "stage",
        state.draftCommand
      );
      qBtn.disabled = Boolean(state.busy || (state.status === "QUEUED" && state.queuedSignature === nextSig));
    });

    const chkTxt = doc.createElement("span");
    chkTxt.className = "gx-exec-autosend-text";
    chkTxt.textContent = ExecCardController.AUTO_SEND_LABEL;

    autoWrap.appendChild(chk);
    autoWrap.appendChild(chkTxt);

    qBtn.addEventListener?.("click", async () => {
      const mode = chk.checked ? "send" : "stage";
      this.setAutoSend(block.blockId, Boolean(chk.checked));
      await this.enqueueInteractiveExec(block, { mode });
      hdr.textContent = `Human-Only [EXEC] (cwd: ${state.cwd}) — ${state.badgeText}`;
      const afterSig = ExecCardController._buildQueueSignature(state.cwd, mode, state.draftCommand);
      qBtn.disabled = Boolean(state.busy || (state.status === "QUEUED" && state.queuedSignature === afterSig));
      if (typeof onRefresh === "function") onRefresh();
    });

    row.appendChild(qBtn);
    row.appendChild(autoWrap);
    panel.appendChild(row);
    bottomBar.appendChild(panel);
    return panel;
  }
}
