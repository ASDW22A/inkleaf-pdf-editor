// SPDX-License-Identifier: GPL-3.0-or-later
import type { PageRangeChoice } from '../shared/page-range';
// Everything a document edit can contain. All coordinates are in PDF user
// space for the page they sit on: points, origin bottom-left, y going up,
// measured against the page *before* any rotation is applied. That way an
// annotation stays glued to the content when someone rotates the page.

export type FontFamily = 'sans' | 'serif' | 'mono';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Base {
  id: string;
}

/**
 * One pen stroke: where it went, and (from a pen that can tell) how hard it
 * was pressed at each point, from 0 to 1.
 */
export interface InkStroke {
  points: [number, number][];
  pressure?: number[];
}

/**
 * Handwriting. A word or a sum written in one go is one mark, however many
 * times the pen was lifted: each lift starts a new stroke in `strokes`. A
 * mark from before strokes were kept together has just `points` (and
 * `pressure`); one with `strokes` has its first stroke in `points` too, so
 * older copies of InkLeaf still show something.
 */
export interface InkAnnot extends Base {
  type: 'ink';
  points: [number, number][];
  pressure?: number[];
  strokes?: InkStroke[];
  color: string;
  width: number;
  opacity: number;
}

export interface LineAnnot extends Base {
  type: 'line' | 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
}

export interface ShapeAnnot extends Base, Box {
  type: 'rect' | 'ellipse';
  color: string;
  width: number;
  fill: string | null;
}

export interface HighlightAnnot extends Base, Box {
  type: 'highlight';
  color: string;
  /** How see-through the fill is, 0 to 1. A highlight over a picture or empty space is half strength unless it says otherwise. */
  opacity?: number;
}

/** How a text mark shows: a highlight over the words, a line under them, a line through them, or a wavy line under them. */
export type MarkupKind = 'highlight' | 'underline' | 'strike' | 'squiggly';

/**
 * A mark on the PDF's own words, made by selecting them: it follows the
 * lines of text exactly. (x, y, w, h) is the box around all of it.
 */
export interface MarkupAnnot extends Base, Box {
  type: 'markup';
  kind: MarkupKind;
  color: string;
  /** How solid the mark is, 0 to 1. A highlight defaults to half, so the words stay readable. */
  opacity?: number;
  /** One box for each line of words, in user space. */
  lines: Box[];
  /** Which way the words read: the page's rotation when the mark was made, like pictures. */
  angle: number;
}

/** A cloud outline around an area: the review mark for "look at this". */
export interface CloudAnnot extends Base, Box {
  type: 'cloud';
  color: string;
  width: number;
  /** How wide one scallop is, in points. Smaller means more bumps. */
  bump?: number;
}

/** A polygon: corners placed one click at a time, then closed. */
export interface PolyAnnot extends Base {
  type: 'poly';
  /** The corners, in user space. */
  points: [number, number][];
  /** True once the last corner joins the first. */
  closed: boolean;
  color: string;
  width: number;
}

/**
 * A callout: a text box with a pointer line to the place it is about, the
 * mark used to write "this bit here" on a drawing.
 */
export interface CalloutAnnot extends Base, TextStyle {
  type: 'callout';
  x: number;
  y: number;
  angle: number;
  /** Where the pointer touches the page, in user space. */
  tip: [number, number];
}

/** Paints over whatever is underneath. Doesn't remove anything from the file. */
export interface WhiteoutAnnot extends Base, Box {
  type: 'whiteout';
  color: string;
  /** Under 1, what's underneath shows through: "make lighter" (repeated-parts.ts). */
  opacity?: number;
}

/** A filled box that also strips the text underneath out of the PDF on save. */
export interface RedactAnnot extends Base, Box {
  type: 'redact';
  color: string;
  /**
   * Set on the invisible box the Edit object tool adds when you delete a
   * native object: it is not painted, but it still removes what is under it
   * from the file on save.
   */
  objectDelete?: true;
  /**
   * What a delete box is taking out. A picture is taken out of the page without
   * touching what it was drawn over; words, shapes and shadings go with the box.
   */
  objectKind?: 'text' | 'image' | 'shape' | 'shading';
  /**
   * Set when the picked shape was moved rather than deleted: the same path is
   * written again, translated by this much, so the file keeps the shape itself
   * instead of a picture of it (see exporter.ts shapeMoves).
   */
  objectMove?: { dx: number; dy: number };
}

/**
 * Where a paragraph's lines sit inside its block. `justify` fills the block:
 * every line but the last reaches both edges, and the last one sits on the
 * paragraph's own side.
 */
export type TextAlign = 'left' | 'center' | 'right' | 'justify';

export interface TextStyle {
  text: string;
  size: number;
  /** Standard PDF font, and the fallback when a custom font can't be used. */
  font: FontFamily;
  /** A document or installed font (see custom-fonts.ts), if one is chosen. */
  family?: string;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
  color: string;
  /** Fill behind the text, or none. */
  background?: string | null;
  /**
   * A line drawn round the box, for a Text box: the frame the words sit in.
   * Missing, null or a zero width means none, which is how a Typewriter mark
   * reads, and how a text box made by the plain Text tool reads.
   */
  border?: { color: string; width: number } | null;
  /**
   * How far apart this block's baselines sit, as a multiple of its size. Unset
   * means the usual 1.2, which is what text typed fresh gets; a paragraph
   * lifted out of a file keeps the spacing the file had.
   */
  leading?: number;
  /** Room above and below the words, in points; a little air when unset. */
  air?: number;
  align?: TextAlign;
  /** 0–1; 1 when missing. */
  opacity?: number;
  /**
   * How wide the box is, in points: lines longer than this wrap onto the
   * next one. Missing means the box is as wide as its longest line.
   */
  wrap?: number;
}

/**
 * Free text. (x, y) is the top-left corner of the text as you read it, and
 * `angle` is how far the text is turned counter-clockwise in user space,
 * normally the page's rotation at the time it was placed so it reads upright.
 */
export interface TextAnnot extends Base, TextStyle {
  type: 'text';
  x: number;
  y: number;
  angle: number;
  /**
   * The box the words fill, measured when the box is created or changed. Kept
   * on the mark so the bar above it and the checks on a save read one box
   * instead of measuring the text their own way. A mark saved before this has
   * none, and is measured when it is read.
   */
  w?: number;
  h?: number;
}

/**
 * An edit to text that was already in the PDF: the original words are removed
 * from the file on save (`cover` marks where), and new text goes in their place.
 */
export interface ReplaceAnnot extends Base, TextStyle {
  type: 'replace';
  x: number;
  y: number;
  angle: number;
  cover: Box & { color: string };
  original: string;
  /**
   * Set when the file's own font for this line could not be reused: it has no
   * character map Inkleaf can read, or it has no glyph for a letter typed. The
   * line is then saved in a standard font, and the save says which font was
   * left behind rather than swapping it quietly.
   */
  unkeptFont?: string;
}

export interface ImageAnnot extends Base, Box {
  type: 'image';
  /** Rotation of the picture itself; the box is always axis-aligned. */
  angle: number;
  /**
   * The picture's own width over its height. Only needed once it's turned
   * to an angle that isn't a quarter turn: the box then is the area the
   * turned picture covers, which no longer says what shape the picture is.
   */
  ratio?: number;
  asset: string;
  /**
   * How see-through the picture is, from 0 to 1. A watermark's opacity comes
   * here, and the page is drawn and saved with it; a picture placed any other
   * way leaves it out and is drawn solid.
   */
  opacity?: number;
  /**
   * Set when this is a picture the PDF itself drew, and the mark only stands
   * for where it should go: the box it was found at. The save moves the real
   * object's placement in the content stream and never draws this mark, so the
   * file keeps the original bytes (see exporter.ts).
   */
  native?: { x: number; y: number; w: number; h: number };
  /**
   * Set on a picture carried out of a shape the page drew: the mark that keeps
   * that shape's own path in the file, moved with this one (see editor.ts
   * liftShapeObject).
   */
  shapeCover?: string;
  /**
   * Set when this picture stands in for one the page itself drew: the box the
   * file has that picture in, which the save takes it out of (a redaction box,
   * the same as an edited line of text). Painted under the picture, so what the
   * app shows where the old picture was is what the saved page draws.
   */
  cover?: Box & { color: string };
}

/** A sticky note: an icon on the page with a comment behind it. */
export interface NoteAnnot extends Base, Box {
  type: 'note';
  text: string;
  color: string;
  /** How solid the icon is, 0 to 1. */
  opacity?: number;
  author: string;
  /** Milliseconds since 1970. */
  created: number;
  /** For a comment read from the file: its object there, and the comment it replies to. */
  fileRef?: string;
  replyTo?: string;
  /**
   * The review state the comment carries in the file, as it names it: Accepted,
   * Rejected, Cancelled, Completed, None, or Marked / Unmarked. Kept as it was
   * found, so a file that went through here comes back with the same review.
   */
  state?: string;
  /** What that state belongs to, as the file names it: Review, or Marked. */
  stateModel?: string;
}

/**
 * A mark made in another app (a drawing, shape, stamp or text mark), read
 * from the file. The file draws it; it can be picked and deleted here.
 */
export interface OtherAnnot extends Base, Box {
  type: 'other';
  /** The PDF's word for what it is: Ink, Square, Stamp, Highlight… */
  subtype: string;
  /** Its object in the file ("12R"), so it can be hidden once deleted. */
  fileRef: string;
  author?: string;
  contents?: string;
}

/** A rubber stamp such as APPROVED or PAID, optionally with a date. */
export interface StampAnnot extends Base, Box {
  type: 'stamp';
  label: string;
  color: string;
  /** Already formatted, or null for no date line. */
  date: string | null;
  /** Turned to read upright on rotated pages, like images. */
  angle: number;
}

/** How a link looks: a border round its box, or none at all. */
export interface LinkBorder {
  color: string;
  /** 0 means no border: the link is invisible until it is hovered. */
  width: number;
  style: 'solid' | 'dashed' | 'underline';
  /** What a reader does when it is clicked. */
  highlight: 'none' | 'invert' | 'outline' | 'inset';
}

/**
 * Where a link goes. A page is kept as this document's own page id, so it
 * stays the right page when pages are moved or deleted; `down` is how far
 * down it lands, the same 0-1 a bookmark uses.
 *
 * A named destination keeps the document's own name, and the place it was
 * found at: a file that still has the name uses it, and a page taken out on
 * its own, where the name is gone, lands at the place instead.
 */
export type LinkTarget =
  | { kind: 'url'; url: string }
  | { kind: 'page'; pageId: string; down: number }
  | { kind: 'named'; name: string; pageId?: string; down?: number }
  | { kind: 'email'; address: string; subject?: string; body?: string };

/**
 * A link on the page: a real PDF /Link annotation, so every reader follows
 * it. Not drawn into the page, and not a mark (own-marks.ts): a flattened
 * link is a box that goes nowhere.
 */
export interface LinkAnnot extends Base, Box {
  type: 'link';
  target: LinkTarget;
  border: LinkBorder;
  /** Set on a link read from the file: its object there ("12R"). */
  fileRef?: string;
}

export type FieldKind = 'text' | 'multiline' | 'checkbox' | 'dropdown';

/** A fillable form field being added to the PDF. */
export interface FieldAnnot extends Base, Box {
  type: 'field';
  kind: FieldKind;
  name: string;
  /** Choices, for dropdowns. */
  options: string[];
  required: boolean;
  angle: number;
}

export type Annot =
  | InkAnnot
  | NoteAnnot
  | StampAnnot
  | FieldAnnot
  | LineAnnot
  | ShapeAnnot
  | HighlightAnnot
  | MarkupAnnot
  | WhiteoutAnnot
  | CloudAnnot
  | PolyAnnot
  | CalloutAnnot
  | RedactAnnot
  | TextAnnot
  | ReplaceAnnot
  | ImageAnnot
  | LinkAnnot
  | OtherAnnot;

export type AnnotType = Annot['type'];

export interface PageRef {
  /** Stable id for this page in this editing session. */
  id: string;
  /** Which loaded PDF it comes from. */
  src: string;
  /** Zero-based page index inside that PDF. */
  index: number;
  /** Extra clockwise rotation added in Inkleaf, on top of the page's own. */
  rotation: number;
  /** Visible area, in the page's user space, when cropped in Inkleaf. */
  crop?: Box;
  /**
   * The size the page was given by Resize, in points as it is shown (after
   * rotation). What is on the page is scaled to fit it and centred; the file
   * gets that size as the page's own box when it is saved.
   */
  resize?: { w: number; h: number };
}

export type FormValue = string | boolean;

// --- things drawn on every page --------------------------------------------------

/**
 * Which pages a mark goes on: every page, a typed range, the page on screen,
 * or the pages picked in the document. It is the shared page-range choice, so
 * the window's control, the preview and the exporter all mean the same thing
 * by it. See shared/page-range.ts and renderer/page-range.ts.
 */
export type PageRange = PageRangeChoice;

/** A watermark's words and how they are set. */
export interface WatermarkText {
  text: string;
  /** Points, before any scaling. */
  size: number;
  color: string;
  font: FontFamily;
  /** A document or installed font (see custom-fonts.ts), if one is chosen. */
  family?: string;
  bold: boolean;
  italic: boolean;
}

/** A picture used as a watermark: an image file, or one page of a PDF. */
export interface WatermarkPicture {
  /** The document asset holding the picture. */
  asset: string;
  /** The file it came from, as the window shows it. */
  name: string;
  /** For a PDF: which of its pages was taken (1-based), and how many it has. */
  page?: number;
  pages?: number;
  /** The picture's own size in points, which is what 100% absolute scale means. */
  width: number;
  height: number;
}

/**
 * Something stamped across pages: a watermark (on top of the page, by
 * default) or a background (behind it). Foxit's Add Watermark and Add
 * Background are one dialog, and this is one shape for both; the two live in
 * Decor.watermark and Decor.background.
 */
export interface Watermark {
  /** The words, when it's a text watermark; null when it's a picture. */
  text: WatermarkText | null;
  /** The picture, when it's an image or a page of a PDF; null when it's text. */
  picture: WatermarkPicture | null;
  /** Degrees counter-clockwise on the page as it is shown. 0 is horizontal. */
  rotation: number;
  /** 0–1 */
  opacity: number;
  /** Behind the page's own content, or on top of it. */
  behind: boolean;
  /** Repeat the mark across the whole page. */
  tiling: boolean;
  /**
   * What the scale is a share of: the page's width (`page`), or the mark's own
   * size (`natural`, which is Foxit's Absolute Scale).
   */
  scaleMode: 'page' | 'natural';
  /** Percent. */
  scale: number;
  /** Which part of the page the mark is held to. */
  anchor: 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';
  /** Points from the page's left or right edge to the mark, for the anchor's side. */
  offsetX: number;
  /** Points from the page's top or bottom edge to the mark. */
  offsetY: number;
  /** Which pages it goes on. */
  range: PageRange;
}

export type NumberStyle = 'n' | 'n-of-total' | 'page-n' | 'page-n-of-total';

export interface PageNumbers {
  style: NumberStyle;
  vertical: 'top' | 'bottom';
  align: TextAlign;
  size: number;
  /** Number shown on the first numbered page. */
  start: number;
  /** Leave the first page (a cover) unnumbered. */
  skipFirst: boolean;
}

/** Text across the top or bottom margin. {page}, {total}, {date}, {file} are filled in. */
export interface Band {
  left: string;
  center: string;
  right: string;
  size: number;
}

export interface Decor {
  watermark: Watermark | null;
  background: Watermark | null;
  numbers: PageNumbers | null;
  header: Band | null;
  footer: Band | null;
  /** The Header and Footer window's six slots. Older files have only `header` and `footer`. */
  hf?: HeaderFooter | null;
}

export interface OutlineItem {
  id: string;
  title: string;
  /** Page it opens, or null if that page is gone. */
  pageId: string | null;
  /** How far down that page it opens, from 0 (the top) to 1; the top when missing. */
  down?: number;
  children: OutlineItem[];
}

/**
 * A file carried inside the PDF itself, in the catalog's own name tree
 * (/Names /EmbeddedFiles). The bytes are part of the document, not of the
 * folder it sits in: they travel with the PDF wherever it is sent.
 */
export interface Attachment {
  /** The name a reader lists it under, and its key in the name tree. */
  name: string;
  /** The file itself. */
  data: Uint8Array;
  /** The description its file specification carries, when it had one. */
  description?: string;
}

/**
 * The document's own properties: the words a reader shows in its title bar and
 * in its own properties window. They live in the file's information
 * dictionary, and null means the file says nothing there: a field cleared in
 * the app is taken out of the file, not written as an empty line.
 */
export interface DocInfo {
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
}

/** The undoable part of a document. */
export interface Snapshot {
  pages: PageRef[];
  annots: Record<string, Annot[]>;
  forms: Record<string, FormValue>;
  /**
   * An XFA form's answers, as pdf.js's annotation storage holds them, by field
   * id. An XFA form is laid out and filled in by pdf.js, not by us, so this is
   * the only copy the document keeps; without it a typed answer is work the
   * document can't see, undo or warn about.
   */
  xfa: Record<string, unknown>;
  decor: Decor;
  /** Bookmarks, once edited in Inkleaf; null keeps the file's own. */
  outline: OutlineItem[] | null;
  /**
   * The document's language as an ISO 639 code, or null for none of this
   * document's own. It is a property of the file, written into its catalog at
   * save, so a screen reader and a search engine know what they are reading.
   */
  lang: string | null;
  /** The files attached to the document, in the order a reader lists them. */
  attachments: Attachment[];
  /**
   * Title, author, subject and keywords, as the file states them or as they
   * were typed in the properties window. Written into the file's information
   * dictionary at save, in whatever script they are in.
   */
  info: DocInfo;
}

export type Tool =
  | 'select' | 'hand' | 'text' | 'typewriter' | 'textbox' | 'edit-text' | 'pen' | 'highlight'
  | 'rect' | 'ellipse' | 'line' | 'arrow' | 'cloud' | 'polygon' | 'callout' | 'whiteout' | 'shade' | 'redact'
  | 'image' | 'sign' | 'eraser' | 'note' | 'stamp' | 'field' | 'crop' | 'object' | 'link';

// --- header and footer ---------------------------------------------------------
/** How the numbers a header or footer prints are written. */

export type NumberFormat = 'western' | 'arabic-indic' | 'roman-lower' | 'roman-upper' | 'letters-lower' | 'letters-upper';



/** The type the header and footer are set in, shared by all six slots. */

export interface HfFont {

  font: FontFamily;

  /** A document or installed font, when one is chosen. */

  family?: string;

  size: number;

  color: string;

  bold: boolean;

  italic: boolean;

}



/** Which pages the header and footer go on. */

export interface HfRange {

  /** 'current' only while the window is open; it is resolved before the settings are stored. */

  mode: 'all' | 'current' | 'range' | 'odd' | 'even';

  from: number;

  to: number;

  /** Number the pages in the order they would be printed, last page first. */

  reverse: boolean;

}



/** The page-number macro's own settings. */

export interface HfNumbers {

  format: NumberFormat;

  /** The number the first page in the range gets. */

  start: number;

}



/** How a {date} macro writes the date. */

export type HfDateFormat = 'locale' | 'short' | 'long' | 'iso';



/** The date macro's own settings. */

export interface HfDate {

  format: HfDateFormat;

}



/** The Bates-number macro's own settings. */

export interface HfBates {

  /** How many digits the number is padded to, 3 to 15. */

  digits: number;

  start: number;

  /** Step between pages; a negative value counts backwards. */

  increment: number;

  prefix: string;

  suffix: string;

  /** Degrees counter-clockwise, for a stamp that has to sit at an angle. */

  rotate: number;

}



/**

 * A header and a footer, each in three slots: left, centre and right. The

 * slots hold text and macros ({page}, {total}, {date}, {file}, {bates});

 * the type, the margins and the page range are shared by all six.

 */

export interface HeaderFooter {

  header: [string, string, string];

  footer: [string, string, string];

  font: HfFont;

  /** Distance from each page edge, in points. */

  margin: { top: number; bottom: number; left: number; right: number };

  numbers: HfNumbers;

  bates: HfBates | null;

  /** Missing on a header and footer saved before the date format was offered. */

  date?: HfDate;

  range: HfRange;

}



