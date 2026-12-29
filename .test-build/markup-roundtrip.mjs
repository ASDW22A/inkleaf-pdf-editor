// tests/markup-roundtrip.mjs
import { PDFArray as PDFArray3, PDFDict as PDFDict3, PDFDocument as PDFDocument2, PDFName as PDFName3, rgb as rgb2 } from "pdf-lib";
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

// src/renderer/debug-log.ts
function logDebug(line) {
  try {
    window.inkleaf.gestureLog?.(`${line}
`);
  } catch {
  }
}
function logCaught(where, err) {
  logDebug(`${where}: ${err instanceof Error ? err.message : String(err)}`);
}

// src/renderer/ids.ts
function newId(prefix = "a") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-3)}`;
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
function rotateVec(x, y, deg) {
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
  return [x * c - y * s, x * s + y * c];
}
function markupStroke(line, kind, angle) {
  const sideways = angle % 180 !== 0;
  const along = sideways ? line.h : line.w;
  const across = sideways ? line.w : line.h;
  const [rx, ry] = rotateVec(1, 0, angle);
  const [dx, dy] = rotateVec(0, -1, angle);
  const cx = line.x + line.w / 2, cy = line.y + line.h / 2;
  const down = kind === "underline" ? across * 0.4 : -across * 0.08;
  const mx = cx + dx * down, my = cy + dy * down;
  return {
    from: [mx - rx * along / 2, my - ry * along / 2],
    to: [mx + rx * along / 2, my + ry * along / 2],
    width: Math.max(0.6, across * 0.07)
  };
}
function markupPath(line, kind, angle) {
  const stroke = markupStroke(line, kind === "strike" ? "strike" : "underline", angle);
  if (kind !== "squiggly") return { points: [stroke.from, stroke.to], width: stroke.width };
  const [ax, ay] = stroke.from;
  const [bx, by] = stroke.to;
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 1) return { points: [stroke.from, stroke.to], width: stroke.width };
  const amplitude = Math.max(0.7, stroke.width * 1.4);
  const steps = Math.max(4, Math.round(length / Math.max(2, amplitude * 1.6)));
  const nx = -(by - ay) / length, ny = (bx - ax) / length;
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t2 = i / steps;
    const off = i === 0 || i === steps ? 0 : i % 2 ? amplitude : -amplitude;
    points.push([ax + (bx - ax) * t2 + nx * off, ay + (by - ay) * t2 + ny * off]);
  }
  return { points, width: Math.max(0.5, stroke.width * 0.85) };
}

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

// src/renderer/decor-data.ts
function defaultWatermark(layer) {
  return {
    text: { text: "", size: 72, color: "#c4314b", font: "sans", bold: false, italic: false },
    picture: null,
    rotation: 0,
    opacity: layer === "background" ? 0.3 : 0.5,
    // a background goes behind the page, a watermark on top of it, as in Foxit
    behind: layer === "background",
    tiling: false,
    scaleMode: "page",
    scale: 50,
    anchor: "center",
    offsetX: 0,
    offsetY: 0,
    range: ALL_PAGES
  };
}
var ANCHORS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right"
];
var isRecord = (v) => typeof v === "object" && v !== null;
function normalizeWatermark(raw, layer) {
  if (!isRecord(raw)) return null;
  const base = defaultWatermark(layer);
  if (typeof raw.text === "string") {
    return {
      ...base,
      text: { ...base.text, text: raw.text, size: Number(raw.size) || 72, color: typeof raw.color === "string" ? raw.color : base.text.color },
      opacity: typeof raw.opacity === "number" ? raw.opacity : base.opacity,
      rotation: raw.diagonal ? 45 : 0,
      scaleMode: "natural",
      scale: 100
    };
  }
  const text = isRecord(raw.text) ? raw.text : null;
  const picture = isRecord(raw.picture) && typeof raw.picture.asset === "string" ? raw.picture : null;
  if (!text && !picture) return null;
  const num = (v, fallback) => typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return {
    text: text ? {
      text: typeof text.text === "string" ? text.text : "",
      size: num(text.size, 72),
      color: typeof text.color === "string" ? text.color : base.text.color,
      font: text.font === "serif" || text.font === "mono" ? text.font : "sans",
      family: typeof text.family === "string" ? text.family : void 0,
      bold: text.bold === true,
      italic: text.italic === true
    } : null,
    picture: picture ? {
      asset: String(picture.asset),
      name: typeof picture.name === "string" ? picture.name : t("Picture"),
      page: typeof picture.page === "number" ? picture.page : void 0,
      pages: typeof picture.pages === "number" ? picture.pages : void 0,
      width: num(picture.width, 0),
      height: num(picture.height, 0)
    } : null,
    rotation: num(raw.rotation, 0),
    opacity: Math.max(0, Math.min(1, num(raw.opacity, base.opacity))),
    behind: typeof raw.behind === "boolean" ? raw.behind : base.behind,
    tiling: raw.tiling === true,
    scaleMode: raw.scaleMode === "natural" ? "natural" : "page",
    scale: num(raw.scale, base.scale),
    anchor: ANCHORS.includes(raw.anchor) ? raw.anchor : "center",
    offsetX: num(raw.offsetX, 0),
    offsetY: num(raw.offsetY, 0),
    range: normalizeRange(raw.range)
  };
}
var ALL_PAGES = { mode: "all", text: "", subset: "all", reverse: false };
function normalizeRange(raw) {
  if (!isRecord(raw)) return ALL_PAGES;
  const subset = raw.subset === "odd" || raw.subset === "even" ? raw.subset : "all";
  if (raw.mode === "range" && typeof raw.text !== "string") {
    const from = Number(raw.from) || 1;
    const to = Number(raw.to) || from;
    return { mode: "range", text: `${from}-${to}`, subset, reverse: false };
  }
  if (raw.mode === "range") return { mode: "range", text: String(raw.text), subset, reverse: raw.reverse === true };
  if (raw.mode === "current") return { mode: "current", text: "", subset, reverse: false };
  if (raw.mode === "selected") return { mode: "selected", text: "", subset, reverse: false };
  return ALL_PAGES;
}
function normalizeDecor(raw) {
  if (!isRecord(raw)) return null;
  const watermark = normalizeWatermark(raw.watermark, "watermark");
  const background = normalizeWatermark(raw.background, "background");
  const numbers = isRecord(raw.numbers) ? raw.numbers : null;
  const header = isRecord(raw.header) ? raw.header : null;
  const footer = isRecord(raw.footer) ? raw.footer : null;
  const hf = normalizeHf(raw.hf);
  return { watermark, background, numbers, header, footer, hf };
}
function normalizeHf(raw) {
  if (!isRecord(raw)) return null;
  const slots = (v) => {
    const list = Array.isArray(v) ? v : [];
    return [0, 1, 2].map((i) => typeof list[i] === "string" ? list[i] : "");
  };
  const font = isRecord(raw.font) ? raw.font : {};
  const margin = isRecord(raw.margin) ? raw.margin : {};
  const numbers = isRecord(raw.numbers) ? raw.numbers : {};
  const range = isRecord(raw.range) ? raw.range : {};
  const mode = range.mode === "current" || range.mode === "range" || range.mode === "odd" || range.mode === "even" ? range.mode : "all";
  const n = (v, fallback) => typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return {
    header: slots(raw.header),
    footer: slots(raw.footer),
    font: {
      font: font.font === "serif" || font.font === "mono" ? font.font : "sans",
      family: typeof font.family === "string" ? font.family : void 0,
      size: n(font.size, 9),
      color: typeof font.color === "string" ? font.color : "#444444",
      bold: font.bold === true,
      italic: font.italic === true
    },
    margin: { top: n(margin.top, 12.7), bottom: n(margin.bottom, 12.7), left: n(margin.left, 12.7), right: n(margin.right, 12.7) },
    numbers: {
      start: n(numbers.start, 1),
      format: typeof numbers.format === "string" ? numbers.format : "western"
    },
    bates: isRecord(raw.bates) ? raw.bates : null,
    date: isRecord(raw.date) ? raw.date : void 0,
    range: { mode, from: n(range.from, 1), to: n(range.to, 1), reverse: range.reverse === true }
  };
}

// src/renderer/own-marks.ts
var OWN = PDFName.of("InkLeafMarks");
var PIECE = PDFName.of("PieceInfo");
var APP = PDFName.of("InkLeaf");
var PRIVATE = PDFName.of("Private");
var IMAGES = PDFName.of("Images");
var CONTENTS = PDFName.of("Contents");
var FORMAT = 1;
function keptAsMark(a) {
  if (a.type === "image" && a.native) return false;
  return a.type !== "note" && a.type !== "field" && a.type !== "redact" && a.type !== "other" && a.type !== "link";
}
function contents(page) {
  const raw = page.node.get(CONTENTS);
  if (!raw) return [];
  const found = page.doc.context.lookup(raw);
  return found instanceof PDFArray ? found.asArray() : [raw];
}
function isOwn(page, entry) {
  const stream = page.doc.context.lookup(entry);
  return stream instanceof PDFStream && stream.dict.get(OWN) === PDFBool.True;
}
function setContents(page, list) {
  page.node.set(CONTENTS, page.doc.context.obj(list));
}
function appData(page) {
  return page.node.lookupMaybe(PIECE, PDFDict)?.lookupMaybe(APP, PDFDict);
}
function forgetAppData(page) {
  const piece = page.node.lookupMaybe(PIECE, PDFDict);
  if (!piece) return;
  piece.delete(APP);
  if (!piece.keys().length) page.node.delete(PIECE);
}
function clearOwnMarks(page, adopted2) {
  const list = contents(page);
  if (adopted2) {
    if (list.some((e) => isOwn(page, e))) setContents(page, list.filter((e) => !isOwn(page, e)));
  } else {
    for (const entry of list) {
      const stream = page.doc.context.lookup(entry);
      if (stream instanceof PDFStream) stream.dict.delete(OWN);
    }
  }
  forgetAppData(page);
}
function newDrawing(page) {
  const p = page;
  p.contentStream = void 0;
  p.contentStreamRef = void 0;
  page.node.normalizedEntries();
}
function contentsNow(page) {
  return new Set(contents(page).map((e) => e.toString()));
}
function describeMarks(page, before, marks, decor, images) {
  const ctx = page.doc.context;
  const drawn2 = contents(page).filter((e) => !before.has(e.toString()));
  if (!drawn2.length && !marks.length && !decor) return;
  for (const entry of drawn2) {
    const stream = ctx.lookup(entry);
    if (stream instanceof PDFStream) stream.dict.set(OWN, PDFBool.True);
  }
  const data = { v: FORMAT, marks: marks.map(withoutHistory) };
  if (decor) data.decor = decor;
  const json = ctx.flateStream(new TextEncoder().encode(JSON.stringify(data)));
  const pictures = ctx.obj({});
  for (const [id, ref] of images) pictures.set(PDFName.of(id), ref);
  const piece = page.node.lookupMaybe(PIECE, PDFDict) ?? ctx.obj({});
  piece.set(APP, ctx.obj({
    LastModified: PDFString.fromDate(/* @__PURE__ */ new Date()),
    Private: ctx.register(json),
    Images: pictures
  }));
  page.node.set(PIECE, piece);
}
function withoutHistory(a) {
  return a.type === "replace" ? { ...a, original: "" } : a;
}
var INKLEAF_ANNOT = PDFName.of("InkLeaf");
var INKLEAF_AUTHOR = "InkLeaf PDF";
var MARKUP_SUBTYPE = {
  highlight: "Highlight",
  underline: "Underline",
  strike: "StrikeOut",
  squiggly: "Squiggly"
};
function replaceMarkup(page, marks, adopted2) {
  const ctx = page.doc.context;
  const list = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (list && adopted2) {
    for (let i = list.size() - 1; i >= 0; i--) {
      const dict = list.lookupMaybe(i, PDFDict);
      const kind = dict?.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText();
      if (dict?.get(INKLEAF_ANNOT) && kind !== void 0 && MARKUP_SUBTYPE_NAMES.has(kind)) list.remove(i);
    }
  }
  for (const m of marks) {
    const quads = [];
    for (const l of m.lines) {
      quads.push(l.x, l.y + l.h, l.x + l.w, l.y + l.h, l.x, l.y, l.x + l.w, l.y);
    }
    if (quads.length < 8 || m.w < 0.5 || m.h < 0.5) continue;
    const when = PDFString.fromDate(/* @__PURE__ */ new Date());
    const solid = markAlpha(m);
    const dict = ctx.obj({
      Type: "Annot",
      Subtype: MARKUP_SUBTYPE[m.kind],
      Rect: [m.x, m.y, m.x + m.w, m.y + m.h],
      QuadPoints: quads,
      C: hexColour(m.color),
      // the mark's own opacity, on the annotation as well as in its
      // appearance: readers that don't look inside the appearance still get
      // the same strength the screen showed
      CA: solid,
      F: 4,
      // print
      NM: PDFHexString.fromText(`InkLeaf ${m.id}`),
      T: PDFHexString.fromText(INKLEAF_AUTHOR),
      InkLeaf: true
    });
    dict.set(PDFName.of("AP"), ctx.obj({ N: ctx.register(markupAppearance(ctx, m)) }));
    dict.set(PDFName.of("M"), when);
    dict.set(PDFName.of("CreationDate"), when);
    page.node.addAnnot(ctx.register(dict));
  }
}
function markupAppearance(ctx, m) {
  const [r, g, b] = hexColour(m.color).map((v) => v.toFixed(3));
  const local = (x, y) => `${(x - m.x).toFixed(2)} ${(y - m.y).toFixed(2)}`;
  const ops = ["q", "/GS0 gs"];
  if (m.kind === "highlight") {
    ops.push(`${r} ${g} ${b} rg`);
    for (const l of m.lines) ops.push(`${local(l.x, l.y)} ${l.w.toFixed(2)} ${l.h.toFixed(2)} re f`);
  } else {
    for (const l of m.lines) {
      const path = markupPath(l, m.kind, m.angle);
      if (path.points.length < 2) continue;
      ops.push(`${r} ${g} ${b} RG ${path.width.toFixed(2)} w 1 J 1 j`);
      ops.push(path.points.map((p, i) => `${local(p[0], p[1])} ${i ? "l" : "m"}`).join(" "));
      ops.push("S");
    }
  }
  ops.push("Q");
  const solid = markAlpha(m);
  const alpha = ctx.obj({ Type: "ExtGState", ca: solid, CA: solid });
  const stream = ctx.stream(ops.join("\n"), {
    Type: "XObject",
    Subtype: "Form",
    FormType: 1,
    BBox: [0, 0, m.w, m.h],
    Resources: { ExtGState: { GS0: ctx.register(alpha) } }
  });
  return stream;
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
function flagMarks(out, has) {
  const info = out.getInfoDict();
  if (has) info.set(OWN, PDFName.of("Yes"));
  else info.delete(OWN);
}
var loads = /* @__PURE__ */ new WeakMap();
function loadForRead(bytes) {
  let loading = loads.get(bytes);
  if (!loading) {
    loading = PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: false });
    loads.set(bytes, loading);
  }
  return loading;
}
var MARKUP_SUBTYPE_NAMES = new Set(Object.values(MARKUP_SUBTYPE));
function ownAnnotations(page) {
  const list = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!list) return [];
  const ids = [];
  for (let i = 0; i < list.size(); i++) {
    const ref = list.get(i);
    if (!(ref instanceof PDFRef)) continue;
    const dict = page.doc.context.lookup(ref);
    const kind = dict instanceof PDFDict ? dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText() : void 0;
    if (dict instanceof PDFDict && dict.get(INKLEAF_ANNOT) && kind && MARKUP_SUBTYPE_NAMES.has(kind)) {
      ids.push(`${ref.objectNumber}R${ref.generationNumber || ""}`);
    }
  }
  return ids;
}
async function readOwnMarks(bytes) {
  let pdf;
  try {
    pdf = await loadForRead(bytes);
  } catch (err) {
    logCaught("own-marks.ts readOwnMarks", err);
    return null;
  }
  const found = { pages: /* @__PURE__ */ new Map(), pictures: /* @__PURE__ */ new Map(), decor: null, annotations: [] };
  const pictureFor = async (images, asset) => {
    const known = found.pictures.get(asset);
    if (known) return known;
    const ref = images?.get(PDFName.of(asset));
    const url = ref ? await pictureOf(pdf, ref) : null;
    if (url) found.pictures.set(asset, url);
    return url;
  };
  const pages = pdf.getPages();
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    found.annotations.push(...ownAnnotations(page));
    const data = appData(page);
    const drawn2 = contents(page).some((e) => isOwn(page, e));
    if (!data && !drawn2) continue;
    if (!data) return null;
    const parsed = readJson(pdf, data.get(PRIVATE));
    if (!parsed || parsed.v !== FORMAT || !Array.isArray(parsed.marks)) return null;
    if (!drawn2 && (parsed.decor || parsed.marks.some(drawnIntoPage))) return null;
    const images = data.lookupMaybe(IMAGES, PDFDict);
    for (const mark of parsed.marks) {
      if (mark.type !== "image") continue;
      if (await pictureFor(images, mark.asset)) continue;
      return null;
    }
    if (parsed.marks.length) found.pages.set(index, parsed.marks.filter(keptAsMark));
    if (parsed.decor && !found.decor) {
      const decor = normalizeDecor(parsed.decor);
      for (const mark of [decor?.watermark, decor?.background]) {
        if (mark?.picture && !await pictureFor(images, mark.picture.asset)) return null;
      }
      if (decor) found.decor = decor;
    }
  }
  return found.pages.size || found.decor ? found : null;
}
function drawnIntoPage(a) {
  return a.type !== "markup";
}
function readJson(pdf, ref) {
  try {
    const stream = ref && pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) return null;
    return JSON.parse(new TextDecoder().decode(decodePDFRawStream(stream).decode()));
  } catch {
    return null;
  }
}
async function pictureOf(pdf, ref) {
  try {
    const stream = pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) return null;
    const dict = stream.dict;
    const width = dict.lookupMaybe(PDFName.of("Width"), PDFNumber)?.asNumber() ?? 0;
    const height = dict.lookupMaybe(PDFName.of("Height"), PDFNumber)?.asNumber() ?? 0;
    if (!width || !height || width * height > 4e7) return null;
    const filters = filterNames(dict);
    const mask = dict.get(PDFName.of("SMask"));
    const maskStream = mask ? pdf.context.lookup(mask) : null;
    if (filters.length === 1 && filters[0] === "DCTDecode" && !maskStream) {
      return `data:image/jpeg;base64,${base64(stream.contents)}`;
    }
    const rgba = new Uint8ClampedArray(width * height * 4);
    if (filters.includes("DCTDecode")) {
      if (filters.length !== 1) return null;
      const jpeg = await decodeJpeg(stream.contents, width, height);
      if (!jpeg) return null;
      rgba.set(jpeg);
    } else {
      const pixels = plainPixels(stream, width, height);
      if (!pixels) return null;
      const { data, channels } = pixels;
      for (let i = 0, o = 0; i < width * height; i++, o += 4) {
        const v = data[i * channels];
        rgba[o] = v;
        rgba[o + 1] = channels === 3 ? data[i * 3 + 1] : v;
        rgba[o + 2] = channels === 3 ? data[i * 3 + 2] : v;
        rgba[o + 3] = 255;
      }
    }
    if (maskStream) {
      if (!(maskStream instanceof PDFRawStream)) return null;
      const alpha = plainPixels(maskStream, width, height);
      if (!alpha || alpha.channels !== 1) return null;
      for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = alpha.data[i];
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
function filterNames(dict) {
  const f = dict.lookup(PDFName.of("Filter"));
  if (!f) return [];
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray) return f.asArray().map((x) => x instanceof PDFName ? x.decodeText() : "?");
  return ["?"];
}
function plainPixels(stream, width, height) {
  const dict = stream.dict;
  if (dict.lookupMaybe(PDFName.of("BitsPerComponent"), PDFNumber)?.asNumber() !== 8) return null;
  if (dict.get(PDFName.of("DecodeParms"))) return null;
  const decode = dict.lookupMaybe(PDFName.of("Decode"), PDFArray)?.asArray().map((n) => n instanceof PDFNumber ? n.asNumber() : NaN);
  if (decode && !decode.every((n, i) => n === i % 2)) return null;
  const space = dict.lookup(PDFName.of("ColorSpace"));
  const channels = space instanceof PDFName ? { DeviceRGB: 3, DeviceGray: 1 }[space.decodeText()] : void 0;
  if (!channels) return null;
  const data = decodePDFRawStream(stream).decode();
  return data.length >= width * height * channels ? { data, channels } : null;
}
async function decodeJpeg(bytes, width, height) {
  const blob = new Blob([bytes], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap || bitmap.width !== width || bitmap.height !== height) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}
function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

// src/renderer/other-marks.ts
import { PDFArray as PDFArray2, PDFDict as PDFDict2, PDFName as PDFName2, PDFNumber as PDFNumber2 } from "pdf-lib";
var MARK_KINDS = /* @__PURE__ */ new Set([
  "Ink",
  "Square",
  "Circle",
  "Line",
  "Polygon",
  "PolyLine",
  "FreeText",
  "Stamp",
  "Highlight",
  "Underline",
  "StrikeOut",
  "Squiggly",
  "Caret",
  "FileAttachment",
  "Sound",
  "Redact"
]);
var NOT_SHOWN = 2 | 32;
async function otherMarksIn(pdf) {
  const found = /* @__PURE__ */ new Map();
  await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
    try {
      const page = await pdf.getPage(index + 1);
      const list = await page.getAnnotations({ intent: "display" });
      const marks = list.filter((a) => a.subtype && MARK_KINDS.has(a.subtype) && a.rect && a.id && !((a.annotationFlags ?? 0) & NOT_SHOWN) && a.titleObj?.str !== INKLEAF_AUTHOR).map((a) => {
        const [x0, y0, x1, y1] = a.rect;
        return {
          id: newId("other"),
          type: "other",
          subtype: a.subtype,
          fileRef: a.id,
          x: Math.min(x0, x1),
          y: Math.min(y0, y1),
          w: Math.abs(x1 - x0),
          h: Math.abs(y1 - y0),
          ...a.titleObj?.str ? { author: a.titleObj.str } : {},
          ...a.contentsObj?.str ? { contents: a.contentsObj.str } : {}
        };
      });
      if (marks.length) found.set(index, marks);
    } catch {
    }
  }));
  return found;
}

// tests/markup-roundtrip.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
var HIGHLIGHT = {
  id: "mk_highlight",
  type: "markup",
  kind: "highlight",
  angle: 0,
  color: "#ffe066",
  x: 100,
  y: 600,
  w: 120,
  h: 14,
  lines: [{ x: 100, y: 600, w: 120, h: 14 }]
};
var UNDERLINE = {
  id: "mk_underline",
  type: "markup",
  kind: "underline",
  angle: 0,
  color: "#c4314b",
  x: 100,
  y: 560,
  w: 90,
  h: 12,
  lines: [{ x: 100, y: 560, w: 90, h: 12 }]
};
var RECT = { id: "mk_rect", type: "rect", x: 100, y: 300, w: 80, h: 40, angle: 0, color: "#c4314b", width: 2, fill: null };
async function save(bytes, marks, adopted2) {
  const pdf = await PDFDocument2.load(bytes);
  const page = pdf.getPage(0);
  clearOwnMarks(page, adopted2);
  newDrawing(page);
  const before = contentsNow(page);
  for (const m of marks) {
    if (m.type === "rect") page.drawRectangle({ x: m.x, y: m.y, width: m.w, height: m.h, borderColor: rgb2(0.77, 0.19, 0.29), borderWidth: m.width });
  }
  describeMarks(page, before, marks, null, /* @__PURE__ */ new Map());
  replaceMarkup(page, marks.filter((a) => a.type === "markup"), adopted2);
  flagMarks(pdf, true);
  return new Uint8Array(await pdf.save());
}
async function ownAnnotations2(bytes) {
  const pdf = await PDFDocument2.load(bytes);
  const found = [];
  for (const page of pdf.getPages()) {
    const list = page.node.lookupMaybe(PDFName3.of("Annots"), PDFArray3);
    if (!list) continue;
    for (let i = 0; i < list.size(); i++) {
      const dict = list.lookupMaybe(i, PDFDict3);
      if (dict?.get(PDFName3.of("InkLeaf"))) found.push(dict.lookupMaybe(PDFName3.of("Subtype"), PDFName3)?.decodeText() ?? "?");
    }
  }
  return found.sort();
}
async function othersSee(bytes) {
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: 0
  });
  const doc = await task.promise;
  try {
    const found = await otherMarksIn(doc);
    return [...found.values()].flat();
  } finally {
    await task.destroy();
  }
}
var blank = await (async () => {
  const pdf = await PDFDocument2.create();
  pdf.addPage([600, 800]);
  return new Uint8Array(await pdf.save());
})();
console.log("\none highlight and one underline, and nothing else on the page");
var MARKS = [HIGHLIGHT, UNDERLINE];
var first = await save(blank, MARKS, false);
check("nothing is drawn into the page for them", await (async () => {
  const pdf = await PDFDocument2.load(first);
  const contents2 = pdf.getPage(0).node.lookupMaybe(PDFName3.of("Contents"));
  return !contents2;
})(), "the page has page content of its own");
check(
  "both are in the file as annotations",
  (await ownAnnotations2(first)).join(",") === "Highlight,Underline",
  (await ownAnnotations2(first)).join(",")
);
console.log("\nopened again");
var back = await readOwnMarks(first);
check("the page describes its marks", !!back);
check(
  "both marks come back, and are the same marks",
  back?.pages.get(0)?.map((a) => `${a.kind}:${a.id}`).sort().join(",") === "highlight:mk_highlight,underline:mk_underline",
  JSON.stringify(back?.pages.get(0)?.map((a) => `${a.kind}:${a.id}`))
);
var adopted = await othersSee(first);
check(
  "they are not picked up as another app\u2019s marks",
  adopted.length === 0,
  adopted.map((a) => `${a.subtype} by ${a.author ?? "?"}`).join(", ")
);
console.log("\nsaved again");
var second = await save(first, back.pages.get(0), true);
var after = await ownAnnotations2(second);
check("both annotations are still in the file, and only those", after.join(",") === "Highlight,Underline", after.join(","));
var again = await readOwnMarks(second);
check(
  "and both are still marks of ours",
  again?.pages.get(0)?.length === 2,
  JSON.stringify(again?.pages.get(0)?.map((a) => a.kind))
);
console.log("\nsaved a third time, to be sure nothing doubles or drifts");
var third = await save(second, again.pages.get(0), true);
var after3 = await ownAnnotations2(third);
check("still one highlight and one underline", after3.join(",") === "Highlight,Underline", after3.join(","));
check("still read back as two marks", (await readOwnMarks(third))?.pages.get(0)?.length === 2);
console.log("\na page with a drawn mark as well");
var drawn = await save(blank, [RECT, HIGHLIGHT], false);
var drawnBack = await readOwnMarks(drawn);
check(
  "the shape and the highlight both come back",
  drawnBack?.pages.get(0)?.length === 2,
  JSON.stringify(drawnBack?.pages.get(0)?.map((a) => a.type))
);
check("the shape is still drawn into the page", await (async () => {
  const pdf = await PDFDocument2.load(drawn);
  const contents2 = pdf.getPage(0).node.lookupMaybe(PDFName3.of("Contents"), PDFArray3);
  return !!contents2 && contents2.size() > 0;
})());
console.log("\na description whose drawing another app merged into the page");
var orphan = await (async () => {
  const pdf = await PDFDocument2.load(blank);
  const page = pdf.getPage(0);
  newDrawing(page);
  describeMarks(page, contentsNow(page), [RECT], null, /* @__PURE__ */ new Map());
  return new Uint8Array(await pdf.save());
})();
check("is left alone", await readOwnMarks(orphan) === null);
console.log(failures ? `
${failures} failed` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
