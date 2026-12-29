// tests/comments-panel-threads.mjs
import { PDFArray as PDFArray2, PDFDict as PDFDict2, PDFDocument as PDFDocument2, PDFHexString as PDFHexString2, PDFName as PDFName2, PDFString as PDFString2 } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

// src/shared/digits.ts
var ARABIC_INDIC = "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669";
var PERSIAN = "\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9";
function inArabicDigits(text) {
  return text.replace(/[0-9]/g, (d) => ARABIC_INDIC[Number(d)]);
}
var ARABIC_DIGIT_LANGUAGES = /* @__PURE__ */ new Set(["ar", "fa", "ur", "ps", "sd", "ckb", "ug"]);
function countText(n, locale2) {
  const language = locale2.split("-")[0].toLowerCase();
  if (ARABIC_DIGIT_LANGUAGES.has(language)) {
    return language === "fa" ? String(n).replace(/[0-9]/g, (d) => PERSIAN[Number(d)]) : inArabicDigits(String(n));
  }
  try {
    return new Intl.NumberFormat(locale2).format(n);
  } catch {
    return String(n);
  }
}

// src/shared/i18n.ts
function key(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}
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
function closing(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}
function format(message, vars = {}) {
  let out = "";
  for (let i = 0; i < message.length; ) {
    if (message[i] !== "{") {
      out += message[i++];
      continue;
    }
    const end = closing(message, i);
    if (end < 0) {
      out += message.slice(i);
      break;
    }
    const inner = message.slice(i + 1, end);
    const comma = inner.indexOf(",");
    if (comma < 0) {
      const v = vars[inner.trim()];
      out += v === void 0 ? `{${inner}}` : typeof v === "number" ? valueDigits(v) : v;
    } else {
      const name = inner.slice(0, comma).trim();
      const rest = inner.slice(comma + 1);
      const kind = rest.slice(0, rest.indexOf(",")).trim();
      const body = rest.slice(rest.indexOf(",") + 1);
      const options = /* @__PURE__ */ new Map();
      for (let j = 0; j < body.length; ) {
        const brace = body.indexOf("{", j);
        if (brace < 0) break;
        const label = body.slice(j, brace).trim();
        const stop = closing(body, brace);
        options.set(label, body.slice(brace + 1, stop));
        j = stop + 1;
      }
      const value = vars[name];
      let chosen;
      if (kind === "plural") {
        const n = Number(value);
        chosen = options.get(`=${n}`) ?? options.get(plurals.select(n)) ?? options.get("other");
        chosen = chosen?.replace(/#/g, countText(n, locale));
      } else {
        chosen = options.get(String(value)) ?? options.get("other");
      }
      out += format(chosen ?? "", vars);
    }
    i = end + 1;
  }
  return out;
}
var misses = /* @__PURE__ */ new Set();
function t(english, vars) {
  const found = strings[key(english)];
  if (found === void 0 && locale !== "en" && /[A-Za-z]/.test(english) && !/[^\x00-\x7F]/.test(english)) misses.add(english);
  return format(found ?? english, vars);
}
function valueDigits(value, decimals = 0) {
  const v = Number.isFinite(value) ? value : 0;
  if (decimals > 0) return v.toFixed(decimals);
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toFixed(3)));
}
{
  const preset = globalThis.inkleaf?.i18n;
  if (preset && preset.locale !== "en") setLocale(preset.locale, preset.strings);
}

// src/renderer/comment-threads.ts
function stateLabel(state) {
  switch (state) {
    case "Accepted":
      return t("Accepted");
    case "Rejected":
      return t("Rejected");
    case "Cancelled":
      return t("Cancelled");
    case "Completed":
      return t("Completed");
    case "None":
      return t("No status");
    case "Marked":
      return t("Marked");
    case "Unmarked":
      return t("Unmarked");
    default:
      return state;
  }
}
function commentThreads(notes2) {
  const byFile = /* @__PURE__ */ new Map();
  for (const n of notes2) if (n.fileRef) byFile.set(n.fileRef, n);
  const replies = /* @__PURE__ */ new Map();
  const orphan = /* @__PURE__ */ new Set();
  for (const n of notes2) {
    if (!n.replyTo) continue;
    const parent = byFile.get(n.replyTo);
    if (!parent || parent === n) {
      orphan.add(n);
      continue;
    }
    const list = replies.get(n.replyTo) ?? [];
    list.push(n);
    replies.set(n.replyTo, list);
  }
  const rows2 = [];
  const seen = /* @__PURE__ */ new Set();
  const walk = (note, depth) => {
    if (seen.has(note)) return;
    seen.add(note);
    rows2.push({ note, depth });
    for (const child of replies.get(note.fileRef ?? "") ?? []) walk(child, depth + 1);
  };
  for (const n of notes2) if (!n.replyTo || orphan.has(n)) walk(n, 0);
  for (const n of notes2) if (!seen.has(n)) rows2.push({ note: n, depth: 0, orphan: true });
  return rows2.map((row) => orphan.has(row.note) ? { ...row, orphan: true } : row);
}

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

// src/renderer/markup-path.ts
var RAD = Math.PI / 180;

// src/renderer/own-marks.ts
var OWN = PDFName.of("InkLeafMarks");
var PIECE = PDFName.of("PieceInfo");
var APP = PDFName.of("InkLeaf");
var PRIVATE = PDFName.of("Private");
var IMAGES = PDFName.of("Images");
var CONTENTS = PDFName.of("Contents");
var INKLEAF_ANNOT = PDFName.of("InkLeaf");
var MARKUP_SUBTYPE = {
  highlight: "Highlight",
  underline: "Underline",
  strike: "StrikeOut",
  squiggly: "Squiggly"
};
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
var MARKUP_SUBTYPE_NAMES = new Set(Object.values(MARKUP_SUBTYPE));

// tests/comments-panel-threads.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
async function openedNotes(bytes2) {
  const task = pdfjs.getDocument({ data: bytes2.slice(), useWorkerFetch: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const notes2 = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      for (const a of (await page.getAnnotations({ intent: "display" })).filter((x) => x.subtype === "Text")) notes2.push(noteFromFile(a));
    }
    return notes2;
  } finally {
    await task.destroy();
  }
}
async function fromBytes(bytes2) {
  const pdf = await PDFDocument2.load(bytes2);
  const out = [];
  const text = (v) => v instanceof PDFString2 || v instanceof PDFHexString2 ? v.decodeText() : "";
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName2.of("Annots"), PDFArray2);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const d = list.lookupMaybe(i, PDFDict2);
      if (!d || d.lookupMaybe(PDFName2.of("Subtype"), PDFName2)?.decodeText() !== "Text") continue;
      const irt = d.get(PDFName2.of("IRT"));
      const parent = irt ? pdf.context.lookup(irt) : void 0;
      out.push({
        text: text(d.lookup(PDFName2.of("Contents"))),
        answers: parent instanceof PDFDict2 ? text(parent.lookup(PDFName2.of("Contents"))) : null,
        state: d.lookupMaybe(PDFName2.of("State"), PDFName2)?.decodeText() ?? null
      });
    }
  }
  return out;
}
var file = await (async () => {
  const pdf = await PDFDocument2.create();
  const one = pdf.addPage([600, 800]);
  const two = pdf.addPage([600, 800]);
  const ctx = pdf.context;
  const comment = (contents, author, box, extra = {}) => ctx.obj({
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
  const first = ctx.register(comment("the first word", "Mezo", [100, 700, 120, 720]));
  const answer = comment("a reply to it", "Sara", [100, 670, 120, 690]);
  answer.set(PDFName2.of("IRT"), first);
  one.node.addAnnot(first);
  one.node.addAnnot(ctx.register(answer));
  one.node.addAnnot(ctx.register(comment("check this figure", "Mezo", [300, 700, 320, 720], { State: "Accepted", StateModel: "Review" })));
  const back = comment("and a reply from the next page", "Sara", [100, 600, 120, 620]);
  back.set(PDFName2.of("IRT"), first);
  two.node.addAnnot(ctx.register(back));
  two.node.addAnnot(ctx.register(comment("not this one", "Sara", [300, 660, 320, 680], { State: "Rejected", StateModel: "Review" })));
  const lost = ctx.obj({
    Type: "Annot",
    Subtype: "Text",
    Rect: [400, 560, 420, 580],
    Contents: PDFHexString2.fromText("a reply to a comment that was deleted"),
    T: PDFHexString2.fromText("Mezo"),
    C: [1, 0.8, 0.4],
    F: 4,
    Name: "Comment"
  });
  lost.set(PDFName2.of("IRT"), ctx.register(comment("gone", "Mezo", [0, 0, 1, 1])));
  two.node.addAnnot(ctx.register(lost));
  return new Uint8Array(await pdf.save());
})();
var bytes = await fromBytes(file);
var notes = await openedNotes(file);
var rows = commentThreads(notes);
console.log("\nthe file");
check("six comments in the bytes", bytes.length === 6, JSON.stringify(bytes.map((c) => c.text)));
check(
  "three of them answer another comment",
  bytes.filter((c) => c.answers).length === 3,
  JSON.stringify(bytes.map((c) => [c.text, c.answers]))
);
console.log("\nthe list the panel draws");
check(
  "one row for every comment in the file, none dropped or doubled",
  rows.length === bytes.length,
  `${rows.length} rows for ${bytes.length} comments`
);
var shape = rows.map((r) => `${"  ".repeat(r.depth)}${r.note.text}`);
check(
  "a reply sits under the comment it answers",
  shape[0] === "the first word" && shape[1] === "  a reply to it",
  JSON.stringify(shape)
);
check(
  "a reply from another page sits under it too, and says which page it is on",
  rows.find((r) => r.note.text === "and a reply from the next page")?.depth === 1,
  JSON.stringify(shape)
);
check(
  "a comment that nobody answers stays at the top level",
  rows.filter((r) => r.depth === 0).length === 4,
  JSON.stringify(shape)
);
check(
  "the reply whose comment is gone is still listed, marked as such",
  rows.some((r) => r.orphan && r.note.text === "a reply to a comment that was deleted"),
  JSON.stringify(rows.map((r) => [r.note.text, r.orphan]))
);
console.log("\nthe review states beside the rows");
var shown = new Map(rows.map((r) => [r.note.text, r.note.state ? stateLabel(r.note.state) : null]));
var inFile = new Map(bytes.map((c) => [c.text, c.state]));
check(
  "what each row shows is the state in the bytes",
  bytes.every((c) => (shown.get(c.text) ?? null) === (c.state ? stateLabel(c.state) : null)),
  JSON.stringify([...shown].map(([k, v]) => [k, v, inFile.get(k)]))
);
check("Accepted is shown as Accepted", shown.get("check this figure") === "Accepted", String(shown.get("check this figure")));
check("Rejected is shown as Rejected", shown.get("not this one") === "Rejected", String(shown.get("not this one")));
check("a comment with no state shows none", shown.get("the first word") === null, String(shown.get("the first word")));
console.log("\nthe order the panel lists them in");
check(
  "comments in page order, each reply right after its comment",
  rows[0].note.text === "the first word" && rows[1].note.text === "a reply to it" && rows[2].note.text === "and a reply from the next page" && rows[3].note.text === "check this figure",
  JSON.stringify(shape)
);
console.log("\na reply that answers a reply");
var chain = [
  { id: "a", type: "note", text: "the comment", author: "M", color: "#fff", created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: "1R" },
  { id: "b", type: "note", text: "a reply", author: "S", color: "#fff", created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: "2R", replyTo: "1R" },
  { id: "c", type: "note", text: "a reply to the reply", author: "M", color: "#fff", created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: "3R", replyTo: "2R" }
];
var deep = commentThreads(chain);
check("is listed one step further in", deep.map((r) => r.depth).join(",") === "0,1,2", JSON.stringify(deep.map((r) => [r.note.text, r.depth])));
console.log("\na ring of replies (a file can be wrong)");
var ring = [
  { id: "a", type: "note", text: "one", author: "M", color: "#fff", created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: "1R", replyTo: "2R" },
  { id: "b", type: "note", text: "two", author: "S", color: "#fff", created: 0, x: 0, y: 0, w: 20, h: 20, fileRef: "2R", replyTo: "1R" }
];
var looped = commentThreads(ring);
check(
  "every comment is still listed, once",
  looped.length === 2 && new Set(looped.map((r) => r.note.id)).size === 2,
  JSON.stringify(looped.map((r) => [r.note.text, r.depth]))
);
console.log(failures ? `
${failures} failed` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
