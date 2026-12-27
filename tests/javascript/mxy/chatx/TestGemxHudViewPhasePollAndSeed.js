import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { GemxHudView } from "../../../../lib/javascript/mxy/chatx/GemxHudView.js";
import { SeedHudRenderer } from "../../../../lib/javascript/mxy/chatx/SeedHudRenderer.js";

function createHudEnv() {
  const timers = new Map();
  let nextTimerId = 1;

  class FakeEl {
    constructor(tag = "div") {
      this.tagName = String(tag).toUpperCase();
      this.id = "";
      this.className = "";
      this.textContent = "";
      this.title = "";
      this.value = "";
      this.style = {};
      this.attrs = {};
      this.parentNode = null;
      this.children = [];
      this.listeners = new Map();
      this._innerHTML = "";
      const self = this;
      this.classList = {
        add(...t) {
          const s = new Set(self.className.split(/\s+/).filter(Boolean));
          t.forEach((x) => s.add(x));
          self.className = Array.from(s).join(" ");
        },
        remove(...t) {
          const s = new Set(self.className.split(/\s+/).filter(Boolean));
          t.forEach((x) => s.delete(x));
          self.className = Array.from(s).join(" ");
        },
        toggle(tok, force) {
          const s = new Set(self.className.split(/\s+/).filter(Boolean));
          const want = force !== undefined ? Boolean(force) : !s.has(tok);
          if (want) s.add(tok);
          else s.delete(tok);
          self.className = Array.from(s).join(" ");
        },
        contains(tok) {
          return self.className.split(/\s+/).filter(Boolean).includes(tok);
        },
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === "id") this.id = String(v);
    }
    getAttribute(k) {
      return this.attrs[k] ?? null;
    }
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    }
    insertBefore(ch, ref) {
      ch.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, ch);
      else this.children.push(ch);
      return ch;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    set innerHTML(html) {
      this._innerHTML = String(html || "");
      this.children = [];
      const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"[^>]*>/gi;
      let m;
      while ((m = idRe.exec(this._innerHTML)) !== null) {
        const child = new FakeEl(m[1]);
        child.id = m[2];
        this.appendChild(child);
      }
    }
    get innerHTML() {
      return this._innerHTML;
    }
    getElementById(targetId) {
      const stack = [...this.children];
      while (stack.length > 0) {
        const cur = stack.shift();
        if (cur.id === targetId) return cur;
        stack.push(...(cur.children || []));
      }
      return null;
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    attachShadow() {
      const sh = new FakeEl("shadow-root");
      this.shadowRoot = sh;
      return sh;
    }
  }

  const body = new FakeEl("body");
  const doc = {
    body,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => body.getElementById(id),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };

  const win = {
    location: { pathname: "/app/chat-phase-1" },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
  };

  return { doc, win, timers };
}

test("GemxHudView v1.11.0 mounts Seed rail/drawer, polls /status every 400ms strictly while in flight, and respects OO line ratchets", async () => {
  const { doc, win, timers } = createHudEnv();
  const phases = [
    { route: "/ingest", phase: "validating", elapsed_ms: 400 },
    { route: "/ingest", phase: "writing", elapsed_ms: 800 },
    { route: "/ingest", phase: "testing", elapsed_ms: 1200 },
  ];
  let statusIdx = 0;
  let resolveIngest = null;
  let resolvePromote = null;

  const mockBridge = {
    tabId: 77,
    sessionId: "gemx:77",
    async getStatus() {
      const active = phases[Math.min(statusIdx, phases.length - 1)] || null;
      statusIdx += 1;
      return { ok: true, data: { active_version: 11, active_operation: active } };
    },
    async listWorkspaceFiles() {
      return { ok: true, data: { files: [] } };
    },
    async getPresets() {
      return {
        ok: true,
        data: {
          projects: ["chatx", "tasks"],
          tiers: ["baseline", "dev", "comprehensive"],
          presets: [
            {
              id: "gemx:dev",
              project: "gemx",
              tier: "dev",
              category: "project",
              label: "gemx — Dev",
              resolved_files: ["AGENTS.md", "@bundle:chatx"],
              skipped_optional: [],
              estimated_tokens: 48000,
            },
          ],
        },
      };
    },
    ingestCapture() {
      return new Promise((resolve) => {
        resolveIngest = resolve;
      });
    },
    applyQuarantine() {
      return new Promise((resolve) => {
        resolvePromote = resolve;
      });
    },
  };

  const hud = new GemxHudView({ doc, win, bridge: mockBridge });
  assert.equal(hud.mount(), true);

  // Passive pollBridgeStatus with active_operation MUST NOT arm an orphan 400ms timer
  await hud.pollBridgeStatus(false);
  assert.equal(timers.size, 0);
  statusIdx = 0;

  const seedRenderer = new SeedHudRenderer({ doc, bridge: mockBridge });
  await seedRenderer.refreshPresets(true);
  const seedBtn = hud.mountSeedControls(seedRenderer);
  assert.equal(seedBtn.textContent, "Seed");

  hud.toggleDrawer("seed");
  assert.equal(hud.drawerMode, "seed");
  assert.equal(hud.els.drawerTitle.textContent, "3-Tier Quick-Seed Launcher");
  assert.equal(seedBtn.classList.contains("active"), true);
  hud.toggleDrawer("seed");
  assert.equal(hud.drawerMode, null);

  hud.blockStates.set("blk-1", { busy: true, badgeText: "Applying…", badgeTone: "info" });
  const ingestPromise = hud.bridge.ingestCapture("[FILE:tasks/docs/AGENTS.md]\n# ok\n[/FILE:tasks/docs/AGENTS.md]");

  const activeTimers = Array.from(timers.values());
  assert.equal(activeTimers.length, 1);
  assert.equal(activeTimers[0].ms, 400);

  await activeTimers[0].fn();
  assert.equal(hud.blockStates.get("blk-1").badgeText, "⏳ /ingest · validating (0.4s)…");

  await activeTimers[0].fn();
  assert.equal(hud.blockStates.get("blk-1").badgeText, "⏳ /ingest · writing (0.8s)…");

  await activeTimers[0].fn();
  assert.equal(hud.blockStates.get("blk-1").badgeText, "⏳ /ingest · testing (1.2s)…");
  assert.match(hud.els.dot.title, /\/ingest · testing/);

  resolveIngest({ ok: true, data: { ok: true } });
  await ingestPromise;
  assert.equal(timers.size, 0);

  const promPromise = hud.bridge.applyQuarantine({});
  assert.equal(timers.size, 1);
  resolvePromote({ ok: true, data: { ok: true } });
  await promPromise;
  assert.equal(timers.size, 0);

  // Verify Deep-Module and monolith ratchet ceilings across touched gemx files
  const hudLines = fs.readFileSync(new URL("../../../../lib/javascript/mxy/chatx/GemxHudView.js", import.meta.url), "utf8").split("\n").length - 1;
  const sprintLines = fs.readFileSync(new URL("../../../../lib/javascript/mxy/chatx/SprintController.js", import.meta.url), "utf8").split("\n").length - 1;
  const seedLines = fs.readFileSync(new URL("../../../../lib/javascript/mxy/chatx/SeedHudRenderer.js", import.meta.url), "utf8").split("\n").length - 1;
  assert.ok(hudLines <= 3455, "GemxHudView.js exceeded 3455L ratchet: " + hudLines);
  assert.ok(sprintLines <= 4623, "SprintController.js exceeded 4623L ratchet: " + sprintLines);
  assert.ok(seedLines <= 750, "SeedHudRenderer.js exceeded 750L ceiling: " + seedLines);
});
