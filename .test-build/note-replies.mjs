// tests/note-replies-roundtrip.mjs
import { PDFArray as PDFArray2, PDFDict as PDFDict2, PDFDocument as PDFDocument2, PDFHexString as PDFHexString2, PDFName as PDFName2, PDFRef as PDFRef2, PDFString as PDFString2 } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

// src/renderer/own-marks.ts
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  rgb
} from "pdf-lib";

// src/renderer/ids.ts
function newId(prefix = "a") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-3)}`;
}

// src/renderer/pdf-date.ts
function parsePdfDate(text) {
  const m = text?.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/);
  if (!m) return null;
  const [, y, mo = "01", d = "01", hh = "00", mi = "00", ss = "00", sign, oh = "00", om = "00"] = m;
  let ms = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss);
  if (sign === "+" || sign === "-") ms -= (sign === "+" ? 1 : -1) * (+oh * 60 + +om) * 6e4;
  return Number.isFinite(ms) ? ms : null;
}

// src/renderer/mark-alpha.ts
function markAlpha(a) {
  if (a.type === "highlight") return a.opacity ?? 0.5;
  if (a.type === "markup") return a.opacity ?? (a.kind === "highlight" ? 0.5 : 1);
  if (a.type === "note") return a.opacity ?? 1;
  return 1;
}

// src/renderer/markup-path.ts
var RAD = Math.PI / 180;

// src/shared/i18n.ts
var strings = {};
var locale = "en";
var plurals = new Intl.PluralRules("en");
function setLocale(code, catalog) {
  locale = code;
  strings = catalog;
  try {
    plurals = new Intl.PluralRules(code);
  } catch {
    plurals = new Intl.PluralRules("en");
  }
}
{
  const preset = globalThis.inkleaf?.i18n;
  if (preset && preset.locale !== "en") setLocale(preset.locale, preset.strings);
}

// src/renderer/own-marks.ts
var OWN = PDFName.of("InkLeafMarks");
var PIECE = PDFName.of("PieceInfo");
var APP = PDFName.of("InkLeaf");
var PRIVATE = PDFName.of("Private");
var IMAGES = PDFName.of("Images");
var CONTENTS = PDFName.of("Contents");
var INKLEAF_ANNOT = PDFName.of("InkLeaf");
var INKLEAF_AUTHOR = "InkLeaf PDF";
var MARKUP_SUBTYPE = {
  highlight: "Highlight",
  underline: "Underline",
  strike: "StrikeOut",
  squiggly: "Squiggly"
};
var WrittenNotes = class {
  refs = /* @__PURE__ */ new Map();
  waiting = [];
  /** A comment now in the output, and the comment it replies to, if it replies to one. */
  add(inFile, ref, dict, repliesTo) {
    this.refs.set(inFile, ref);
    if (!repliesTo) return;
    const parent = this.refs.get(repliesTo);
    if (parent) dict.set(PDFName.of("IRT"), parent);
    else this.waiting.push({ dict, parent: repliesTo });
  }
  /**
   * Points every reply at its comment. A reply whose comment is not in this
   * file (its page was dropped, or it was deleted) is written as a comment on
   * its own rather than pointing at nothing.
   */
  finish() {
    for (const { dict, parent } of this.waiting) {
      const ref = this.refs.get(parent);
      if (ref) dict.set(PDFName.of("IRT"), ref);
    }
    this.waiting.length = 0;
  }
};
function replaceNotes(page, notes, adopted, written) {
  const ctx = page.doc.context;
  const list = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (list && adopted) {
    const subtype = (d) => d?.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString();
    for (let i = list.size() - 1; i >= 0; i--) {
      const annot = list.lookupMaybe(i, PDFDict);
      const kind = subtype(annot);
      const parent = annot?.lookupMaybe(PDFName.of("Parent"), PDFDict);
      if (kind === "/Text" || kind === "/Popup" && subtype(parent) === "/Text") list.remove(i);
    }
  }
  for (const n of notes) {
    const when = PDFString.fromDate(new Date(n.created));
    const dict = ctx.obj({
      Type: "Annot",
      Subtype: "Text",
      Rect: [n.x, n.y, n.x + n.w, n.y + n.h],
      Contents: PDFHexString.fromText(n.text),
      T: PDFHexString.fromText(n.author || INKLEAF_AUTHOR),
      C: hexColour(n.color),
      CA: markAlpha(n),
      // ours, like the text marks: a saved file can tell its own annotations
      // from another app's (other-marks.ts, ownAnnotations above)
      InkLeaf: true,
      Name: "Comment",
      F: 4 | 16 | 8,
      // print, no zoom, no rotate: an icon that stays icon-sized
      Open: false
    });
    dict.set(PDFName.of("M"), when);
    dict.set(PDFName.of("CreationDate"), when);
    if (n.state) {
      dict.set(PDFName.of("State"), PDFName.of(n.state));
      dict.set(PDFName.of("StateModel"), PDFName.of(n.stateModel || "Review"));
    }
    const ref = ctx.register(dict);
    page.node.addAnnot(ref);
    written?.add(n.fileRef ?? "", ref, dict, n.replyTo);
  }
}
function noteFromFile(a) {
  const [x0, y0, x1, y1] = a.rect;
  const c = a.color && a.color.length >= 3 ? a.color : [255, 209, 102];
  return {
    id: newId("note"),
    type: "note",
    // our icon is a fixed 20 pt square, anchored at the note's top-left
    x: Math.min(x0, x1),
    y: Math.max(y0, y1) - 20,
    w: 20,
    h: 20,
    text: a.contentsObj?.str ?? "",
    author: a.titleObj?.str ?? "",
    color: `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`,
    created: parsePdfDate(a.creationDate ?? a.modificationDate) ?? Date.now(),
    ...a.id ? { fileRef: a.id } : {},
    ...a.inReplyTo ? { replyTo: a.inReplyTo } : {},
    ...a.state?.name ? { state: a.state.name } : {},
    ...a.stateModel?.name ? { stateModel: a.stateModel.name } : {}
  };
}
function pdfColour(hex) {
  const v = hex.replace("#", "");
  const full = v.length === 3 ? v.split("").map((c) => c + c).join("") : v.padEnd(6, "0");
  const n = parseInt(full.slice(0, 6), 16);
  return rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
}
var hexColour = (hex) => {
  const c = pdfColour(hex);
  return [c.red, c.green, c.blue];
};
var MARKUP_SUBTYPE_NAMES = new Set(Object.values(MARKUP_SUBTYPE));

// tests/note-replies-roundtrip.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
async function commentsIn(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const list = await page.getAnnotations({ intent: "display" });
      for (const a of list.filter((x) => x.subtype === "Text")) out.push({ page: p - 1, ...a });
    }
    return out;
  } finally {
    await task.destroy();
  }
}
async function openedNotes(bytes) {
  return (await commentsIn(bytes)).map((a) => ({ page: a.page, note: noteFromFile(a) }));
}
async function writtenComments(bytes) {
  const pdf = await PDFDocument2.load(bytes);
  const out = [];
  const text = (v) => v instanceof PDFString2 || v instanceof PDFHexString2 ? v.decodeText() : "";
  pdf.getPages().forEach((page, index) => {
    const list = page.node.lookupMaybe(PDFName2.of("Annots"), PDFArray2);
    if (!list) return;
    for (let i = 0; i < list.size(); i++) {
      const d = list.lookupMaybe(i, PDFDict2);
      if (!d || d.lookupMaybe(PDFName2.of("Subtype"), PDFName2)?.decodeText() !== "Text") continue;
      const irt = d.get(PDFName2.of("IRT"));
      const parent = irt ? pdf.context.lookup(irt) : void 0;
      out.push({
        page: index,
        id: (() => {
          const ref = list.get(i);
          return ref instanceof PDFRef2 ? `${ref.objectNumber}R` : "";
        })(),
        text: text(d.lookup(PDFName2.of("Contents"))),
        author: text(d.lookup(PDFName2.of("T"))),
        inReplyTo: parent instanceof PDFDict2 ? text(parent.lookup(PDFName2.of("Contents"))) : null,
        state: d.lookupMaybe(PDFName2.of("State"), PDFName2)?.decodeText(),
        stateModel: d.lookupMaybe(PDFName2.of("StateModel"), PDFName2)?.decodeText()
      });
    }
  });
  return out;
}
var source = await (async () => {
  const pdf = await PDFDocument2.create();
  const one = pdf.addPage([600, 800]);
  const two = pdf.addPage([600, 800]);
  const ctx = pdf.context;
  const comment = (contents, author, box, extra = {}) => {
    const dict = ctx.obj({
      Type: "Annot",
      Subtype: "Text",
      Rect: box,
      Contents: PDFHexString2.fromText(contents),
      T: PDFHexString2.fromText(author),
      C: [1, 0.8, 0.4],
      F: 4,
      Name: "Comment",
      ...extra
    });
    return dict;
  };
  const first = ctx.register(comment("the first word", "Mezo", [100, 700, 120, 720]));
  const answer = comment("a reply to it", "Sara", [100, 670, 120, 690]);
  answer.set(PDFName2.of("IRT"), first);
  one.node.addAnnot(first);
  one.node.addAnnot(ctx.register(answer));
  const marked = ctx.register(comment("check this figure", "Mezo", [300, 700, 320, 720], { State: "Accepted", StateModel: "Review" }));
  const rejected = comment("not this one", "Sara", [300, 660, 320, 680], { State: "Rejected", StateModel: "Review" });
  const far = comment("and a reply from the next page", "Sara", [100, 600, 120, 620]);
  far.set(PDFName2.of("IRT"), first);
  two.node.addAnnot(marked);
  two.node.addAnnot(ctx.register(rejected));
  two.node.addAnnot(ctx.register(far));
  return new Uint8Array(await pdf.save());
})();
console.log("\nthe file as another reader left it");
var seen = await writtenComments(source);
check(
  "five comments, two of them replies",
  seen.length === 5 && seen.filter((c) => c.inReplyTo).length === 2,
  JSON.stringify(seen.map((c) => [c.text, c.inReplyTo]))
);
check("two carry a review state", seen.filter((c) => c.state).length === 2, JSON.stringify(seen.map((c) => [c.text, c.state])));
console.log("\nopened here");
var opened = await openedNotes(source);
var byText = new Map(opened.map(({ note }) => [note.text, note]));
check(
  "a reply knows the comment it answers",
  byText.get("a reply to it")?.replyTo === byText.get("the first word")?.fileRef,
  `reply says ${byText.get("a reply to it")?.replyTo}, its comment is ${byText.get("the first word")?.fileRef}`
);
check("and so does a reply from another page", byText.get("and a reply from the next page")?.replyTo === byText.get("the first word")?.fileRef);
check(
  "Accepted comes back as Accepted",
  byText.get("check this figure")?.state === "Accepted" && byText.get("check this figure")?.stateModel === "Review",
  JSON.stringify([byText.get("check this figure")?.state, byText.get("check this figure")?.stateModel])
);
check("Rejected comes back as Rejected", byText.get("not this one")?.state === "Rejected");
console.log("\nsaved again");
var saved = await (async () => {
  const pdf = await PDFDocument2.create();
  const out = [pdf.addPage([600, 800]), pdf.addPage([600, 800])];
  const written = new WrittenNotes();
  for (const index of [0, 1]) {
    const here = opened.filter((o) => o.page === index).map((o) => o.note);
    replaceNotes(out[index], here, false, written);
  }
  written.finish();
  return new Uint8Array(await pdf.save());
})();
var after = await writtenComments(saved);
check("all five comments are still there", after.length === 5, JSON.stringify(after.map((c) => c.text)));
check(
  "every reply still points at its comment",
  after.filter((c) => c.inReplyTo).length === 2 && after.find((c) => c.text === "a reply to it")?.inReplyTo === "the first word" && after.find((c) => c.text === "and a reply from the next page")?.inReplyTo === "the first word",
  JSON.stringify(after.map((c) => [c.text, c.inReplyTo]))
);
check(
  "and the replies are not written as comments on their own",
  after.every((c) => c.text !== "a reply to it" || c.inReplyTo),
  JSON.stringify(after)
);
check(
  "the review states are still written",
  after.find((c) => c.text === "check this figure")?.state === "Accepted" && after.find((c) => c.text === "check this figure")?.stateModel === "Review" && after.find((c) => c.text === "not this one")?.state === "Rejected",
  JSON.stringify(after.map((c) => [c.text, c.state, c.stateModel]))
);
console.log("\nopened again");
var again = await openedNotes(saved);
var againBy = new Map(again.map(({ note }) => [note.text, note]));
check(
  "the reply still knows its comment",
  againBy.get("a reply to it")?.replyTo === againBy.get("the first word")?.fileRef,
  `reply says ${againBy.get("a reply to it")?.replyTo}, its comment is ${againBy.get("the first word")?.fileRef}`
);
check("the reply from the next page too", againBy.get("and a reply from the next page")?.replyTo === againBy.get("the first word")?.fileRef);
check(
  "the review state comes back",
  againBy.get("check this figure")?.state === "Accepted" && againBy.get("not this one")?.state === "Rejected",
  JSON.stringify([againBy.get("check this figure")?.state, againBy.get("not this one")?.state])
);
console.log("\na reply whose comment is not in the file");
var orphan = await (async () => {
  const pdf = await PDFDocument2.create();
  const page = pdf.addPage([600, 800]);
  const written = new WrittenNotes();
  replaceNotes(page, [{ ...opened[0].note, id: "lonely", text: "a reply to nothing", replyTo: "goneR", fileRef: "xR" }], false, written);
  written.finish();
  return new Uint8Array(await pdf.save());
})();
var lonely = (await writtenComments(orphan))[0];
check(
  "is written as a comment on its own, not pointing at nothing",
  lonely?.text === "a reply to nothing" && !lonely.inReplyTo,
  JSON.stringify(lonely)
);
console.log(failures ? `
${failures} failed` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
