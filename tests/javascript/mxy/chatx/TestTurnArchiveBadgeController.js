import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";
import { TurnArchiveBadgeController } from "../../../../lib/javascript/mxy/chatx/TurnArchiveBadgeController.js";

function makeMiniEl(tag = "SPAN") {
  const classes = new Set();
  return {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    title: "",
    parentNode: null,
    children: [],
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    },
    insertBefore(ch, ref) {
      ch.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(ch);
      else this.children.splice(idx, 0, ch);
      return ch;
    },
    classList: {
      toggle(cls, force) {
        const next = force !== undefined ? Boolean(force) : !classes.has(cls);
        if (next) classes.add(cls);
        else classes.delete(cls);
        return next;
      },
      contains(cls) {
        return classes.has(cls);
      },
    },
  };
}

test("test_hydrateFromPayload_sets", () => {
  assert.equal(TurnArchiveBadgeController.extractChatId("/u/1/app/chat42"), "chat42");
  assert.equal(TurnArchiveBadgeController.extractChatId("/u/0/app"), "");

  const ctrl = new TurnArchiveBadgeController();
  ctrl.syncScope("/u/0/app/chat42");
  const changed = ctrl.hydrateFromPayload({
    archive_status: { chat_id: "chat42", archived_turns: [1, 2, 18], saving_turns: [19] },
  });
  assert.equal(changed, true);
  assert.equal(ctrl.getTurnStatus(18), "archived");
  assert.equal(ctrl.getTurnStatus(19), "saving");
  assert.equal(ctrl.getTurnStatus(20), "missing");

  ctrl.markArchived("chat42", 19);
  assert.equal(ctrl.getTurnStatus(19), "archived");
});

test("test_applyTurnBadge_tones", () => {
  let httpCalls = 0;
  const ctrl = new TurnArchiveBadgeController({
    onArchiveTurn: async () => {
      httpCalls += 1;
      return { ok: true };
    },
  });
  ctrl.syncScope("/app/scroll99");
  ctrl.hydrateFromPayload({ chat_id: "scroll99", archived_turns: [1, 2], saving_turns: [3] });
  const badge = makeMiniEl("SPAN");

  assert.equal(ctrl.applyTurnBadge(badge, 2, 5), "archived");
  assert.equal(badge.textContent, "T2/5");
  assert.equal(badge.classList.contains("gx-turn-archived"), true);
  assert.equal(badge.attrs["data-archive-state"], "archived");

  assert.equal(ctrl.applyTurnBadge(badge, 3, 5), "saving");
  assert.equal(badge.classList.contains("gx-turn-saving"), true);

  assert.equal(ctrl.applyTurnBadge(badge, 4, 5), "missing");
  assert.equal(badge.classList.contains("gx-turn-missing"), true);
  assert.match(badge.title, /click to archive Turn 4/i);
  assert.equal(httpCalls, 0, "Scroll badge updates must trigger zero HTTP calls");
});

test("test_handleBadgeClick_missing", async () => {
  const archivedReqs = [];
  const ctrl = new TurnArchiveBadgeController({
    onArchiveTurn: async (turnNum) => {
      archivedReqs.push(turnNum);
      return { ok: true, turnIndex: turnNum };
    },
  });
  ctrl.syncScope("/app/click77");
  ctrl.hydrateFromPayload({ chat_id: "click77", archived_turns: [1] });
  const badge = makeMiniEl("SPAN");
  ctrl.applyTurnBadge(badge, 1, 3);
  const skipRes = await ctrl.handleBadgeClick();
  assert.equal(skipRes.skipped, true);
  assert.equal(archivedReqs.length, 0);

  ctrl.applyTurnBadge(badge, 2, 3);
  const res = await ctrl.handleBadgeClick();
  assert.equal(res.ok, true);
  assert.deepEqual(archivedReqs, [2]);
  assert.equal(ctrl.getTurnStatus(2), "saving");
});

test("test_mountDriftPill_canary", () => {
  const rail = makeMiniEl("DIV");
  const anchor = makeMiniEl("BUTTON");
  rail.appendChild(anchor);
  const doc = { createElement: (t) => makeMiniEl(t) };
  const ctrl = new TurnArchiveBadgeController({ doc });
  ctrl.syncScope("/app/drift88");
  const pill = ctrl.mountDriftPill(rail, anchor);
  assert.equal(pill.id, "gxArchiveDriftPill");
  assert.equal(pill.textContent, "ARCHIVE DRIFT");
  assert.equal(pill.classList.contains("gx-drift-visible"), false);

  ctrl.setDriftState("drift88", { drift: true, reason: "ARCHIVE DRIFT: 0 turns matched" });
  assert.equal(pill.classList.contains("gx-drift-visible"), true);
  assert.match(pill.title, /ARCHIVE DRIFT/);

  ctrl.setDriftState("drift88", { drift: false, reason: "" });
  assert.equal(pill.classList.contains("gx-drift-visible"), false);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/TurnArchiveBadgeController.js"
  );
  assert.deepEqual(
    findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "TurnArchiveBadgeController.js"),
    []
  );
});
