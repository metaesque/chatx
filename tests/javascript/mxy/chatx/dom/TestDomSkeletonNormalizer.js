import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findJsDocViolationsInSource } from "../../../../../bin/check_chatx.js";
import { DomSkeletonNormalizer } from "../../../../../lib/javascript/mxy/chatx/dom/DomSkeletonNormalizer.js";

test("test_normalizeHtml_stripsNoise", () => {
  const raw = [
    '<div _nghost-ng-c42="" _ngcontent-ng-c42="" id="ng-menu-deadbeef"',
    ' class="cdk-menu mat-ripple ng-star-inserted" style="--mat-ripple-color: red; color: blue;"',
    ' jslog="123; BardVeMetadataKey:[1]" data-bardvemetadatakey="x">',
    '<span class="mat-ripple-element" style="transform: scale(2);"></span>',
    '<button aria-controls="ng-menu-99" class="btn mdc-ripple-upgraded">Click me</button>',
    '<div data-gemx-injected="1">HUD</div>',
    "</div>",
  ].join("");

  const skel = DomSkeletonNormalizer.normalizeHtml(raw);
  assert.equal(
    skel,
    '<div class="cdk-menu" id="ng-menu-*" style="color: blue"><button aria-controls="ng-menu-*" class="btn"></button></div>'
  );
  assert.equal(skel.includes("_ngcontent"), false);
  assert.equal(skel.includes("_nghost"), false);
  assert.equal(skel.includes("BardVeMetadataKey"), false);
  assert.equal(skel.includes("mat-ripple"), false);
  assert.equal(skel.includes("deadbeef"), false);
});

test("test_parseHtmlToDom_selectors", () => {
  const dom = DomSkeletonNormalizer.parseHtmlToDom(
    '<div class="cdk-overlay-container"><div id="ng-menu-a12f" role="menu"><button role="menuitem">Show thinking</button></div></div>'
  );
  const menu = dom.querySelector('.cdk-overlay-container [id^="ng-menu-"]');
  assert.ok(menu);
  assert.equal(menu.getAttribute("role"), "menu");
  const item = menu.querySelector('[role="menuitem"]');
  assert.ok(item);
  assert.equal(item.tagName, "BUTTON");
});

test("test_captureAncestorHtml_depth", () => {
  const dom = DomSkeletonNormalizer.parseHtmlToDom(
    '<main><section><model-response><message-actions><button id="leaf" _ngcontent-ng-c7=""></button></message-actions></model-response></section></main>'
  );
  const leaf = dom.querySelector("#leaf");
  const cap = DomSkeletonNormalizer.captureAncestorHtml(leaf, { ancestors: 2 });
  assert.equal(cap.levelsClimbed, 2);
  assert.deepEqual(cap.tagPath, ["model-response", "message-actions", "button"]);
  assert.equal(cap.skeleton, '<model-response><message-actions><button id="leaf"></button></message-actions></model-response>');
  assert.equal(cap.rawHtml.includes("_ngcontent-ng-c7"), true);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../../lib/javascript/mxy/chatx/dom/DomSkeletonNormalizer.js"
  );
  assert.deepEqual(findJsDocViolationsInSource(fs.readFileSync(srcPath, "utf8"), "DomSkeletonNormalizer.js"), []);
});
