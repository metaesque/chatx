import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ComposerDomStamper } from "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js";
import { findJsDocViolationsInSource } from "../../../../bin/check_chatx.js";

function makeTextNode(value) {
  return {
    nodeType: 3,
    nodeName: "#text",
    parentNode: null,
    get nodeValue() {
      return this._val;
    },
    set nodeValue(v) {
      this._val = String(v ?? "");
    },
    get textContent() {
      return this._val;
    },
    set textContent(v) {
      this._val = String(v ?? "");
    },
    _val: String(value ?? ""),
  };
}

function makeElement(tag, attrs = {}, children = []) {
  const attrMap = { ...attrs };
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    className: attrMap.class || "",
    parentNode: null,
    childNodes: [],
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    },
    get firstChild() {
      return this.childNodes[0] || null;
    },
    get firstElementChild() {
      return this.children[0] || null;
    },
    get lastElementChild() {
      const els = this.children;
      return els.length > 0 ? els[els.length - 1] : null;
    },
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join("");
    },
    set textContent(v) {
      this.childNodes = v === "" ? [] : [makeTextNode(v)];
      for (const c of this.childNodes) c.parentNode = this;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrMap, name) ? attrMap[name] : null;
    },
    setAttribute(name, val) {
      attrMap[name] = String(val);
      if (name === "class") node.className = String(val);
    },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    dispatchEvent(evt) {
      this._dispatchedEvents = this._dispatchedEvents || [];
      this._dispatchedEvents.push(evt);
      return true;
    },
  };
  for (const child of children) {
    node.appendChild(typeof child === "string" ? makeTextNode(child) : child);
  }
  return node;
}

test("test_serializeEditorMarkdown_quillLists", () => {
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["\u200bSprint checklist:"]),
    makeElement("ol", {}, [
      makeElement("li", { "data-list": "ordered" }, [
        makeElement("span", { class: "ql-ui", contenteditable: "false" }, ["ignored-ui"]),
        "First gate",
      ]),
      makeElement("li", { "data-list": "ordered" }, ["Second gate"]),
      makeElement("li", { "data-list": "bullet", class: "ql-indent-1" }, ["Nested bullet note"]),
    ]),
    makeElement("ul", {}, [
      makeElement("li", {}, ["Standard unordered item"]),
    ]),
  ]);

  const md = ComposerDomStamper.serializeEditorMarkdown(editor);
  assert.equal(
    md,
    [
      "Sprint checklist:",
      "1. First gate",
      "2. Second gate",
      "  - Nested bullet note",
      "- Standard unordered item",
    ].join("\n")
  );
});

test("test_stampComposerDomSync_inPlaceKvNodes", () => {
  const orderedList = makeElement("ol", {}, [
    makeElement("li", { "data-list": "ordered" }, ["\u200bActivate RT0001 GST"]),
    makeElement("li", { "data-list": "ordered" }, ["Prep Roland call sheet"]),
  ]);
  const bulletList = makeElement("ol", {}, [
    makeElement("li", { "data-list": "bullet" }, ["Keep zero inline backticks"]),
    makeElement("li", { "data-list": "bullet" }, ["[WMC-KV] mentions inside user bullets must stay intact"]),
  ]);
  const userTailNote = makeElement("p", {}, ["[WMC-KV] prose discussion line must never be pruned."]);
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["[HIGH]"]),
    makeElement("p", {}, ["Action items:"]),
    orderedList,
    bulletList,
    userTailNote,
  ]);

  let execCommandCalls = 0;
  let selectionCalls = 0;
  const doc = {
    defaultView: {
      getSelection() {
        selectionCalls += 1;
        throw new Error("getSelection must not be called during composer stamping");
      },
    },
    createRange() {
      selectionCalls += 1;
      throw new Error("createRange must not be called during composer stamping");
    },
    execCommand() {
      execCommandCalls += 1;
      throw new Error("execCommand must not be called during composer stamping");
    },
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
    createElement: (tag) => makeElement(tag),
  };

  const res = ComposerDomStamper.stampComposerDomSync(doc, {
    stripGearTag: true,
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt}\n\n[WMC-KV-PAD v1 chat=t1: 01=abcdef]\n[WMC-KV t=1 pin=123456]`,
    }),
  });

  assert.equal(res.stamped, true);
  assert.equal(execCommandCalls, 0);
  assert.equal(selectionCalls, 0);
  assert.equal(/[\u200b\ufeff]/.test(orderedList.textContent), false);
  assert.match(res.promptText, /1\. Activate RT0001 GST\n2\. Prep Roland call sheet/);
  assert.match(res.promptText, /- Keep zero inline backticks\n- \[WMC-KV\] mentions inside user bullets/);
  assert.equal(res.promptText.includes("[HIGH]"), false);

  assert.equal(orderedList.parentNode, editor);
  assert.equal(bulletList.parentNode, editor);
  assert.equal(userTailNote.parentNode, editor);
  assert.equal(editor.firstElementChild.textContent, "Action items:");
  assert.equal(editor.lastElementChild.getAttribute("data-wmc-kv-trailer"), "1");
  assert.equal(editor.lastElementChild.textContent, "[WMC-KV t=1 pin=123456]");

  const firstPassPadEl = editor.children[editor.children.length - 2];
  const firstPassPinEl = editor.lastElementChild;

  ComposerDomStamper.stampComposerDomSync(doc, {
    stripGearTag: false,
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt.replace(/\n\[WMC-KV-PAD[\s\S]*$/, "")}\n\n[WMC-KV-PAD v1 chat=t1: 01=abcdef]\n[WMC-KV t=1 pin=999999]`,
    }),
  });
  assert.equal(editor.children[editor.children.length - 2], firstPassPadEl);
  assert.equal(editor.lastElementChild, firstPassPinEl);
  assert.equal(editor.lastElementChild.textContent, "[WMC-KV t=1 pin=999999]");

  const restamp = ComposerDomStamper.stampComposerDomSync(doc, {
    stripGearTag: false,
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt.replace(/\n\[WMC-KV-PAD[\s\S]*$/, "")}\n\n[WMC-KV t=2 pin=fedcba]`,
    }),
  });
  assert.equal(restamp.stamped, true);
  const trailerNodes = editor.children.filter((el) => el.getAttribute("data-wmc-kv-trailer") === "1");
  assert.equal(trailerNodes.length, 1);
  assert.equal(trailerNodes[0], firstPassPadEl);
  assert.equal(trailerNodes[0].textContent, "[WMC-KV t=2 pin=fedcba]");
  assert.equal(userTailNote.parentNode, editor);

  const srcPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../lib/javascript/mxy/chatx/ComposerDomStamper.js"
  );
  const srcText = fs.readFileSync(srcPath, "utf8");
  assert.deepEqual(findJsDocViolationsInSource(srcText, "ComposerDomStamper.js"), []);
});

test("test_replaceStagedComposerDom_atomicLists", () => {
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["[HIGH]"]),
    makeElement("ul", {}, [makeElement("li", { "data-list": "bullet" }, ["Stale prior bullet"])]),
    makeElement("p", { "data-wmc-kv-trailer": "1" }, ["[WMC-KV t=1 pin=111111]"]),
  ]);
  const doc = {
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
    createElement: (tag) => makeElement(tag),
  };

  const firstStage = [
    "\ufeff[HIGH]",
    "",
    "Review these bullets:",
    "- \u200bTop-level bullet alpha",
    "  - Nested bullet beta",
    "    - Deep nested bullet gamma",
    "1. Ordered step one",
  ].join("\n");

  const r1 = ComposerDomStamper.replaceStagedComposerDom(doc, firstStage, {
    stampTextFn: (txt) => ({ stamped: true, promptText: `${txt}\n\n[WMC-KV t=2 pin=222222]` }),
  });
  assert.equal(r1.replaced, true);
  assert.equal(r1.stamped, true);
  assert.equal(/[\u200b\ufeff]/.test(editor.textContent), false);
  assert.equal(editor.textContent.includes("Stale prior bullet"), false);
  assert.equal((editor.textContent.match(/\[HIGH\]/g) || []).length, 1);
  assert.equal(
    ComposerDomStamper.serializeEditorMarkdown(editor),
    [
      "[HIGH]",
      "",
      "Review these bullets:",
      "- Top-level bullet alpha",
      "  - Nested bullet beta",
      "    - Deep nested bullet gamma",
      "1. Ordered step one",
    ].join("\n")
  );

  const secondStage = "[HIGH]\n- Single replacement bullet";
  const r2 = ComposerDomStamper.replaceStagedComposerDom(doc, secondStage);
  assert.equal(r2.replaced, true);
  assert.equal((editor.textContent.match(/\[HIGH\]/g) || []).length, 1);
  assert.equal(editor.children.filter((el) => el.getAttribute("data-wmc-kv-trailer") === "1").length, 0);
  assert.equal(ComposerDomStamper.serializeEditorMarkdown(editor), secondStage);
});

test("test_cleanZeroWidthInDom_preservesUiSpans", () => {
  const uiSpan = makeElement("span", { class: "ql-ui", contenteditable: "false" }, ["\u200b"]);
  const bodySpan = makeElement("span", {}, ["\u200bClean\ufeff item"]);
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("ul", {}, [makeElement("li", { "data-list": "bullet" }, [uiSpan, bodySpan])]),
  ]);

  assert.equal(ComposerDomStamper.stripZeroWidthText("\ufeff- \u200bHello"), "- Hello");
  const cleaned = ComposerDomStamper.cleanZeroWidthInDom(editor);
  assert.equal(cleaned, 1);
  assert.equal(uiSpan.textContent, "\u200b");
  assert.equal(bodySpan.textContent, "Clean item");
});

test("test_stampComposerDomSync_blockReceipts", () => {
  const listNode = makeElement("ul", {}, [
    makeElement("li", { "data-list": "bullet" }, ["Keep list intact across receipt restamps"]),
  ]);
  const proseMention = makeElement("p", {}, ["[WMC-BLOCK-RECEIPTS] prose note stays untouched."]);
  const staleReceipt = makeElement("p", {}, ["[WMC-BLOCK-RECEIPTS v1 t=2: T1#1=PENDING(EXEC)]"]);
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["[HIGH]"]),
    listNode,
    proseMention,
    staleReceipt,
  ]);
  const doc = {
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
    createElement: (tag) => makeElement(tag),
  };

  assert.equal(
    ComposerDomStamper.serializeEditorMarkdown(editor),
    "[HIGH]\n- Keep list intact across receipt restamps\n[WMC-BLOCK-RECEIPTS] prose note stays untouched."
  );

  const r1 = ComposerDomStamper.stampComposerDomSync(doc, {
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt}\n\n[WMC-BLOCK-RECEIPTS v1 t=3: T2#1=APPLIED(FILE) T2#2=SKIPPED(EXEC)]\n[WMC-KV t=3 pin=445566]`,
    }),
  });
  assert.equal(r1.stamped, true);
  assert.equal(listNode.parentNode, editor);
  assert.equal(proseMention.parentNode, editor);
  const trailers = editor.children.filter((el) => el.getAttribute("data-wmc-kv-trailer") === "1");
  assert.equal(trailers.length, 2);
  assert.equal(trailers[0], staleReceipt);
  assert.match(trailers[0].textContent, /^\[WMC-BLOCK-RECEIPTS v1 t=3:/);
  assert.equal(trailers[1].textContent, "[WMC-KV t=3 pin=445566]");

  ComposerDomStamper.stampComposerDomSync(doc, {
    stampTextFn: (txt) => ({ stamped: true, promptText: txt }),
  });
  assert.equal(editor.children.filter((el) => el.getAttribute("data-wmc-kv-trailer") === "1").length, 0);
});

test("test_stripLeadingGearFromDom_homeRowPosix", () => {
  const listNode = makeElement("ul", {}, [
    makeElement("li", { "data-list": "bullet" }, ["Preserve list node identity"]),
  ]);
  const editor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["/carbon high"]),
    makeElement("p", {}, ["Verify home-row strip:"]),
    listNode,
  ]);
  const doc = {
    querySelector: (sel) => (sel.includes("ql-editor") ? editor : null),
    createElement: (tag) => makeElement(tag),
  };

  const res = ComposerDomStamper.stampComposerDomSync(doc, {
    stripGearTag: true,
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt}\n\n[WMC-KV t=1 pin=778899]`,
    }),
  });
  assert.equal(res.stamped, true);
  assert.equal(res.promptText.includes("/carbon"), false);
  assert.equal(editor.firstElementChild.textContent, "Verify home-row strip:");
  assert.equal(listNode.parentNode, editor);

  const posixEditor = makeElement("div", { class: "ql-editor" }, [
    makeElement("p", {}, ["/auto/dir/mounted.txt"]),
    makeElement("p", {}, ["/Users/alice/notes.md"]),
  ]);
  const posixDoc = {
    querySelector: (sel) => (sel.includes("ql-editor") ? posixEditor : null),
    createElement: (tag) => makeElement(tag),
  };
  const posixRes = ComposerDomStamper.stampComposerDomSync(posixDoc, {
    stripGearTag: true,
    stampTextFn: (txt) => ({
      stamped: true,
      promptText: `${txt}\n\n[WMC-KV t=1 pin=112233]`,
    }),
  });
  assert.equal(posixRes.stamped, true);
  assert.equal(posixEditor.firstElementChild.textContent, "/auto/dir/mounted.txt");
  assert.match(posixRes.promptText, /^\/auto\/dir\/mounted\.txt\n\/Users\/alice\/notes\.md/);
});
