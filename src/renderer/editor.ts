// SPDX-License-Identifier: GPL-3.0-or-later
import { startAutoScroll } from './auto-scroll';
import { DragComposite } from './drag-composite';
import type { AutoScroll } from './auto-scroll';
import { clearPageText, holdToSelect, onShadeSelection, onTextMarks, selectedLines, selectWordAt, startTextSelect } from './text-select';
import type { EditorDoc } from './document';
import { annotBounds, clockwiseDegrees, dragHandle, dragPictureFrame, dragPictureSide, handlesFor, HANDLE_HIT, hitTest, inkStrokes, MIN_TEXT_WIDTH, moveAnnot, newId, normBox, PICTURE_SIDE_START, pictureFrame, Point, rotateVec, rubOut, strokeAt, tidyStroke, turnHandle, turnImage, withStrokes } from './geometry';
import { linkLook, turnGuide } from './render';
import { DEFAULT_STYLES, LINE_COLOUR, loadStyles, saveStyles, ToolStyles } from './styles';
import { TextEditor } from './text-editor';
import type { FontDropReason } from './custom-fonts';
import { blockHasOtherStyles, blockLinesRunOff, breakLines, INK_ASCENT, INK_DESCENT, lineText, looksWrapped, originalFamily, paragraphOf, paragraphReplacement, replacementFor, runAt, runBox, textRuns, within } from './text-finder';
import { BASELINE, leadingOf, lineWidth, measureText } from './fonts';
import type { Annot, Box, CalloutAnnot, FieldAnnot, FieldKind, ImageAnnot, InkAnnot, InkStroke, LinkBorder, MarkupAnnot, MarkupKind, NoteAnnot, StampAnnot, TextAnnot, Tool, WhiteoutAnnot } from './types';
import { isModalOpen } from './ui';
import { isMobile } from '../shared/platform';
import { currentLocale, t } from '../shared/i18n';
import type { PageView, Viewer } from './viewer';
import type { HiddenPicture } from './viewer';
import { scanPageDrawn, scanPageObjects } from './object-scan';
import type { PDFPageProxy } from './pdf';
import type { PageObject } from './object-scan';
import { objectAt, stepObject, matching } from './object-tool';
import type { ObjectFilter, ObjectSelection } from './object-tool';
import { logCaught } from './debug-log';

type Drag =
  | { kind: 'pan'; x: number; y: number; left: number; top: number }
  | { kind: 'move'; view: PageView; original: Annot; start: Point; moved: boolean; editOnClick?: boolean; hidden?: HiddenPicture; composite?: boolean; target?: Annot }
  | { kind: 'handle'; view: PageView; original: Annot; index: number }
  | { kind: 'turn'; view: PageView; original: ImageAnnot; centre: Point; start: number }
  | { kind: 'ink'; view: PageView; id: string; points: Point[]; pressure: number[] | null; base: InkAnnot | null }
  | { kind: 'box'; view: PageView; id: string; start: Point }
  | { kind: 'line'; view: PageView; id: string; start: Point }
  | { kind: 'erase'; view: PageView; erased: number }
  | { kind: 'crop'; view: PageView; start: Point; el: HTMLDivElement }
  | { kind: 'linkbox'; view: PageView; start: Point; el: HTMLDivElement }
  | { kind: 'textbox'; view: PageView; start: Point; el: HTMLDivElement }
  | { kind: 'move-many'; view: PageView; originals: Annot[]; start: Point; moved: boolean; pressed: Selection; targets?: Annot[] }
  | { kind: 'marquee'; view: PageView; start: Point; el: HTMLDivElement; moved: boolean };

/** Who new comments are from; set in the comments panel. */
export function commentAuthor(): string {
  try {
    return localStorage.getItem('inkleaf.author') ?? '';
  } catch (err) {
    logCaught('editor.ts commentAuthor', err);
    return '';
  }
}

/** Default size of a new form field of each kind, in points. */
const FIELD_SIZES: Record<FieldKind, [number, number]> = {
  text: [170, 22], multiline: [220, 64], checkbox: [14, 14], dropdown: [150, 22],
};
/** A link made with a click rather than a drag: about a line of text. */
const DEFAULT_LINK_WIDTH = 180;
const DEFAULT_LINK_HEIGHT = 18;
/** A Text box made with a click rather than a drag: a short paragraph's width. */
const DEFAULT_TEXTBOX_WIDTH = 220;

const FIELD_NAMES: Record<FieldKind, string> = {
  text: 'Text', multiline: 'Comments', checkbox: 'Check', dropdown: 'Choice',
};

export interface Placement {
  assetId: string;
  /** Default width in points when dropped. */
  width: number;
  /** Tool to return to afterwards. */
  then: Tool;
}

/** The box that holds all of these boxes. *//**
 * The page's own copy of a picture mark, as the page draws it now: what a drag
 * of that mark leaves out of the page until it is dropped. A mark made from the
 * file's picture (ImageAnnot.native) is drawn by the page itself, so there is
 * nothing else on screen to hide it with.
 */
function nativeCover(a: Annot): HiddenPicture | undefined {
  if (a.type !== 'image' || !a.native) return undefined;
  return { box: { x: a.x, y: a.y, w: a.w, h: a.h } };
}

const boxUnion = (boxes: readonly Box[]): Box => {
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

const BOX_TOOLS = new Set<Tool>(['highlight', 'rect', 'ellipse', 'cloud', 'whiteout', 'shade', 'redact', 'field']);
/** The tools that may open a line of the page's own text for typing. */
const EDIT_TEXT_TOOLS = new Set<Tool>(['edit-text', 'object', 'select']);
/** A pen stroke started within this long (ms) of the last one, close to it, joins it as one mark. */
const JOIN_MS = 1500;

export interface Selection {
  pageId: string;
  id: string;
}

/**
 * What a click on the page leaves alone, so it can take the cursor: InkLeaf's
 * own text boxes, ordinary form fields, and an XFA form's own fields, tick
 * boxes, lists and buttons (pdf.js draws those itself, in .xfaLayer).
 */
const TYPED_INTO = '.text-editor, .form-field, .xfaLayer :is(input, textarea, select, button)';

/**
 * True when the file has a font for the line but it can't be used for the
 * edit (no readable character map, no glyph for a letter typed). The one
 * reason that isn't a loss is 'missing': the file never carried a font
 * program for the line, so a standard font is all it ever had.
 */
const lostFont = (reason: FontDropReason | null | undefined) =>
  reason === 'unreadable' || reason === 'not-unicode' || reason === 'coverage' || reason === 'width';

/**
 * A drag that changes the document waits for a frame between two updates: one
 * frame at 60Hz, so a pointer that reports faster than the screen can show it
 * cannot make the same page do the same work twice for one picture.
 */
const DRAG_FRAME_MS = 16;

/** The drags that change the document as they go, and so go through a frame. */
const FRAMED_DRAGS = new Set<Drag['kind']>(['move', 'move-many', 'handle', 'turn']);

/** Which edge of the selection's own box the marks line up on. */
export type AlignHow = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom';

/** Which way round three or more marks are spread evenly. */
export type DistributeAxis = 'across' | 'down';

/** The box round a set of marks, which is what they line up against. */
function unionBounds(marks: Annot[]): Box {
  const boxes = marks.map(annotBounds);
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

/** Whether two boxes overlap at all, for the marquee. */
function boxesMeet(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * A stamp's date line, written the way the interface writes dates: the app's
 * language, not the computer's. A stamp saved on an Arabic Inkleaf reads in
 * Arabic on any machine, and one made on an English Inkleaf stays Latin.
 */
function stampDate(): string {
  return new Date().toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

export class Editor extends EventTarget {
  tool: Tool = 'select';
  /**
   * Everything selected, in the order it was picked. The last one is the mark
   * the panel and the handles describe (see `selection`), so one mark selected
   * behaves exactly as it always did.
   */
  private selected: Selection[] = [];
  /** What the Edit object tool has picked, of the page's own PDF objects. */
  objectSelection: ObjectSelection | null = null;
  /** Everything the Edit object tool has picked: a box can catch several. */
  objectSelections: ObjectSelection[] = [];
  /** Which kinds of native object the Edit object tool can pick. */
  objectFilter: ObjectFilter = 'all';
  styles: ToolStyles = loadStyles();
  placement: Placement | null = null;
  readonly text: TextEditor;
  /**
   * Asked before switching to a tool. Returning false blocks the switch and
   * fires a 'locked' event naming the tool, so the app can explain why.
   */
  canUseTool: (tool: Tool) => boolean = () => true;

  private drag: Drag | null = null;
  /** The middle-click scroll, while one is running. */
  private autoScroll: AutoScroll | null = null;
  /** A press with the Edit object tool that will lift a page picture on its first move. */
  private liftOnMove: { view: PageView; pointerId: number } | null = null;
  /**
   * A press that landed on a picture the PDF drew, held until the scan that
   * turns that picture into a mark comes back: the drag the press started
   * begins as soon as the mark exists, so the first drag moves it.
   */
  private pick: { pointerId: number; ux: number; uy: number } | null = null;
  /** A polygon being drawn: the page and mark it lives in, and the corners so far. */
  private polygon: { pageId: string; id: string; points: Point[] } | null = null;
  private spaceDown = false;
  /** The last handwriting mark and when its last stroke ended, so the next stroke close by can join it. */
  private lastInk: { pageId: string; id: string; at: number } | null = null;
  /** Set once a pen (stylus) is used: from then on a finger on the page moves it instead of drawing. */
  private penSeen = false;
  private toolBeforeSpace: Tool | null = null;
  private clipboard: { annot: Annot; pasteCount: number } | null = null;
  private hoverOutline: HTMLDivElement | null = null;
  private ghost: HTMLImageElement | null = null;
  /** Pictures cut out of the page for marks that move the page's own pictures, by the mark's asset id. */
  private cutOuts = new Map<string, HTMLCanvasElement>();
  /** The eight grips that widen a text box while it is being typed in. */
  private grips: Record<string, HTMLDivElement> | null = null;
  /** The box as it was when a grip drag began, so Escape can put it back. */
  private gripFrom: Annot | null = null;
  /**
   * A text box's new shape while one of its handles is being dragged, drawn as
   * an outline over the page. The box itself only takes it when the pointer is
   * let go, so the words never re-wrap frame by frame under the drag.
   */
  private resizeGhost: HTMLDivElement | null = null;
  private resizeTarget: Annot | null = null;
  /** The outline that follows the pointer while marks are dragged, and the veil over where they still are. */
  private moveGhosts: HTMLDivElement[] = [];
  private moveVeils: HTMLDivElement[] = [];
  /**
   * The box's own line while it is being typed in. The page draws that line
   * for a selected box, but a box being typed in is not "selected", so without
   * this the squares would sit round nothing. It is the same dashed line, on
   * the same four points as the squares.
   */
  private boxFrame: HTMLDivElement | null = null;
  /** The picture drawn under the pointer from a copy of the page (see drag-composite.ts). */
  readonly dragComposite = new DragComposite({
    // under the words and the marks, over the page and its own pictures
    insert: (view, canvas) => view.el.insertBefore(canvas, view.text),
  });
  /** When the last pointer event arrived, so a mouse-only drag can tell it is on its own. */
  private lastPointerAt = 0;
  /** The last mouse position a mouse-only drag was given. */
  private lastMouse: [number, number] | null = null;
  /** The newest movement of a framed drag, waiting for the frame that applies it. */
  private queuedDrag: PointerEvent | null = null;
  /** The timer that ends the wait for that frame, when the budget has not run out yet. */
  private queuedDragTimer = 0;
  /** When the last framed movement was applied, so the next one can wait its turn. */
  private lastDragApply = 0;
  /** Scanned native objects for each page, cleared whenever a pick could change them. */
  private objectCache = new Map<string, PageObject[]>();

  constructor(private viewer: Viewer, private getDoc: () => EditorDoc | null) {
    super();
    this.text = new TextEditor(viewer, getDoc);
    // After Esc the box stays selected, so it can be dragged or restyled
    // straight away without hunting for it again.
    this.text.onFinished = ({ pageId, id, kept, byKey }) => {
      this.layoutGrips();
      if (kept) void this.reflowAfterEdit(pageId, id);
      if (kept && byKey) this.select({ pageId, id });
      this.dispatchEvent(new CustomEvent('selectionchange'));
    };
    this.text.onStarted = () => this.dispatchEvent(new CustomEvent('selectionchange'));
    // the grips sit at the box's ends, so they move whenever the box does
    this.text.onLayout = () => this.layoutGrips();
    // the first letter typed decides a new box's edge: the bar follows it, so
    // it shows the edge the words are on rather than the one they started with
    this.text.onAlignChosen = () => this.dispatchEvent(new CustomEvent('stylechange'));
    // Escape in the middle of a grip drag puts the box back and lets him carry
    // on typing, rather than ending the session on a half-made resize
    this.text.onEscape = () => this.cancelGripDrag();
    this.text.onStyleKey = (name) => {
      const a = this.activeAnnot()?.annot;
      if (a && (a.type === 'text' || a.type === 'replace' || a.type === 'callout')) this.applyStyle('text', { [name]: !a[name] });
    };
    this.attach();
    onTextMarks((kind) => this.markSelectedText(kind), () => {
      // the Highlight tool, dragged across words: they're highlighted at once
      if (this.tool !== 'highlight') return false;
      return this.markSelectedText('highlight');
    });
    onShadeSelection(() => this.shadeSelectedText());
  }

  /**
   * After a line of the page's own words is edited: when the new words no
   * longer fit the line, the paragraph is broken again and its lines are laid
   * out where the old ones were. A line the paragraph no longer needs is
   * covered, so its old words come out of the file with the rest.
   *
   * The paragraph may grow only into space that is empty on the page. Words
   * below it belong to the file, and moving them is a different job, so a
   * paragraph that needs more room than there is stays a single-line edit.
   */
  private async reflowAfterEdit(pageId: string, annotId: string) {
    const doc = this.doc;
    const view = this.viewer.views.get(pageId);
    const annot = doc?.annots(pageId).find((a) => a.id === annotId);
    if (!doc || !view?.viewport || !annot || annot.type !== 'replace') return;
    if (!annot.text.trim() || annot.text === annot.original) return;
    const runs = await textRuns(view).catch(() => []);
    // the run this box was made from: its cover is that run's own box
    const cover = annot.cover;
    const run = runs.find((r) => {
      const b = runBox(r);
      return Math.abs(b.x - cover.x) < 1.5 && Math.abs(b.y - cover.y) < 1.5 && Math.abs(b.w - cover.w) < 3 && Math.abs(b.h - cover.h) < 3;
    });
    if (!run) return;
    const paragraph = paragraphOf(runs, run);
    const at = paragraph.findIndex((line) => line.includes(run));
    if (at < 0) return;

    const style = { ...annot, text: '' };
    // it still fits the line it was on: nothing to reflow
    const wasOn = boxUnion(paragraph[at].map((r) => runBox(r)));
    if (measureText({ ...style, text: annot.text }).width <= wasOn.w) return;
    // the paragraph's own width: the widest line it already has
    const width = Math.max(...paragraph.map((line) => boxUnion(line.map((r) => runBox(r))).w));
    if (!(width > 0)) return;
    // the edited line's words give way to the new ones; the rest stay as they are
    const words = paragraph.map((line, i) => (i === at ? annot.text.trim() : lineText(line))).filter((t) => t);
    const lines = breakLines(words.join(' '), style, width);
    if (!lines.length || (lines.length === paragraph.length && lines.every((t, i) => t === lineText(paragraph[i])))) return;

    // room for the lines the paragraph didn't have
    const leading = annot.size * leadingOf(annot);
    const lastBaseline = Math.min(...paragraph.map((line) => line[0].y));
    const extra = Math.max(0, lines.length - paragraph.length);
    if (extra) {
      const below = runs.filter((r) => Math.abs(r.angle - run.angle) < 1 && r.y < lastBaseline - annot.size * 0.5)
        .map((r) => runBox(r));
      const top = below.length ? Math.max(...below.map((b) => b.y + b.h)) : 0;
      if (lastBaseline - extra * leading - annot.size * 0.24 < top + 1) return;
    }

    doc.removeAnnot(pageId, annot.id);
    // the block's own left edge, so a line can be put on the edge the
    // paragraph uses rather than the left edge of whatever line it replaces
    const blockLeft = Math.min(...paragraph.map((line) => Math.min(...line.map((r) => r.x))));
    const edge = annot.align === 'right' || annot.align === 'center' || annot.align === 'justify' ? blockLeft : null;
    for (let i = 0; i < lines.length; i++) {
      const line = paragraph[i];
      const first = line?.[0];
      const x = edge ?? (first ? first.x : paragraph[0][0].x);
      const y = first ? first.y : lastBaseline - (i - paragraph.length + 1) * leading;
      const angle = first ? first.angle : annot.angle;
      const [dx, dy] = rotateVec(0, annot.size * BASELINE, angle);
      const cover = line ? boxUnion(line.map((r) => runBox(r))) : { x, y: y - annot.size * INK_DESCENT, w: width, h: annot.size * (INK_ASCENT + INK_DESCENT) };
      const text = lines[i] ?? '';
      doc.addAnnot(pageId, { ...annot, id: newId('r'), x: x + dx, y: y + dy, angle, text, cover: { ...cover, color: annot.cover.color } });
    }
    doc.commit();
    clearPageText();
  }

  /**
   * Marks the selected words of the PDF: a highlight over each line of them,
   * or a line under or through them. One mark for each page they're on.
   */
  markSelectedText(kind: MarkupKind, colour?: string): boolean {
    const doc = this.doc;
    if (!doc || !this.canUseTool('highlight')) return false;
    // a style shortcut brings its own colour; otherwise the Highlight tool's, or the usual line colour
    const color = colour ?? (kind === 'highlight' ? this.styles.highlight.color : LINE_COLOUR);
    let last: { pageId: string; id: string } | null = null;
    for (const { page, lines } of selectedLines()) {
      const view = this.viewer.viewAt(page);
      if (!view?.viewport) continue;
      const boxes = lines.map((r) => {
        const [x0, y0] = this.viewer.toUser(view, r.left, r.top);
        const [x1, y1] = this.viewer.toUser(view, r.right, r.bottom);
        return normBox(x0, y0, x1, y1);
      }).filter((b) => b.w > 0.5 && b.h > 0.5);
      if (!boxes.length) continue;
      const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
      const annot: MarkupAnnot = {
        id: newId('mk'), type: 'markup', kind, color, lines: boxes,
        opacity: kind === 'highlight' ? this.styles.highlight.opacity : 1,
        x: x0, y: y0, w: x1 - x0, h: y1 - y0, angle: doc.displayRotation(view.ref),
      };
      doc.addAnnot(view.ref.id, annot);
      last = { pageId: view.ref.id, id: annot.id };
    }
    if (!last) return false;
    doc.commit();
    clearPageText();
    this.select(last);
    return true;
  }

  /**
   * Shades the selected words: a see-through box over each line of them, in the
   * Shading tool's colour, so the page still shows through and the words stay
   * readable. One box per line, so a selection down a paragraph follows the
   * words instead of squaring off the gaps beside them.
   */
  shadeSelectedText(): boolean {
    const doc = this.doc;
    if (!doc || !this.canUseTool('shade')) return false;
    const { color, opacity } = this.styles.shade;
    let last: { pageId: string; id: string } | null = null;
    for (const { page, lines } of selectedLines()) {
      const view = this.viewer.viewAt(page);
      if (!view?.viewport) continue;
      for (const r of lines) {
        const [x0, y0] = this.viewer.toUser(view, r.left, r.top);
        const [x1, y1] = this.viewer.toUser(view, r.right, r.bottom);
        const box = normBox(x0, y0, x1, y1);
        if (box.w <= 0.5 || box.h <= 0.5) continue;
        const annot: WhiteoutAnnot = { id: newId('sh'), type: 'whiteout', color, opacity, ...box };
        doc.addAnnot(view.ref.id, annot);
        last = { pageId: view.ref.id, id: annot.id };
      }
    }
    if (!last) return false;
    doc.commit();
    clearPageText();
    this.select(last);
    return true;
  }

  private get doc() {
    return this.getDoc();
  }

  /** A drag (drawing, moving, resizing) is under way. */
  get gesturing(): boolean {
    return this.drag !== null;
  }

  // --- hooks used by the viewer ---------------------------------------------

  hidden(): Set<string> {
    const ids = new Set<string>();
    const doc = this.doc;
    if (this.text.active && doc) {
      const found = doc.findAnnot(this.text.editingId);
      if (found?.annot.type === 'text') ids.add(found.annot.id);
    }
    return ids;
  }

  coverOnly(): Set<string> {
    const doc = this.doc;
    if (!this.text.active || !doc) return new Set();
    const found = doc.findAnnot(this.text.editingId);
    return found?.annot.type === 'replace' ? new Set([found.annot.id]) : new Set();
  }

  selectedId(): string | null {
    return this.text.active ? null : this.selection?.id ?? null;
  }

  // --- tool & selection --------------------------------------------------------

  setTool(tool: Tool) {
    // leaving the Polygon tool keeps the corners placed so far
    if (this.polygon && tool !== 'polygon') this.finishPolygon(false);
    if (!this.canUseTool(tool)) {
      this.dispatchEvent(new CustomEvent<Tool>('locked', { detail: tool }));
      return;
    }
    if (this.text.active) this.text.finish();
    if (tool !== 'image' && tool !== 'sign') this.cancelPlacement();
    if (tool !== 'select') this.select(null);
    if (tool !== 'object' && this.objectSelection) this.setObjectSelection(null);
    // The list is read again when the press asks for it (pickObject), not here:
    // a scan started before the page can be read comes back empty and is kept,
    // and then a click on an object picks nothing at all.
    if (tool === 'object') this.objectCache.clear();
    const wasLink = this.tool === 'link';
    this.tool = tool;
    // every link box shows while the Link tool is in hand: a link with no
    // border is invisible otherwise, and he cannot audit what he cannot see
    linkLook.tool = tool === 'link';
    if (linkLook.tool || wasLink) this.viewer.redraw();
    this.viewer.container.dataset.tool = tool;
    this.viewer.setTextSelectable(tool === 'select' || tool === 'highlight');
    if (tool !== 'select') clearPageText();
    this.clearHover();
    // A press on a picture must start its drag inside the press, so the pages
    // on screen have their pictures read as soon as a tool that picks them is
    // chosen, not only when the pointer happens to rest on one.
    if (tool === 'select' || tool === 'object') this.warmVisiblePages();
    this.dispatchEvent(new CustomEvent('toolchange'));
  }

  /**
   * Follows the link under the pointer, if there is one: the app decides where
   * it goes (a page here, or out to a browser), so this only says which link.
   */
  private openLinkAt(view: PageView, ux: number, uy: number): boolean {
    const link = this.topmostAt(view, ux, uy, (a) => a.type === 'link');
    if (!link) return false;
    this.select({ pageId: view.ref.id, id: link.id });
    this.dispatchEvent(new CustomEvent<{ pageId: string; id: string }>('link-open', { detail: { pageId: view.ref.id, id: link.id } }));
    return true;
  }

  /** Reads the pictures of every page that is on screen now. */
  private warmVisiblePages() {
    for (const view of this.viewer.views.values()) {
      if (view.pdfPage && view.renderedKey) this.warmOnePage(view);
    }
  }

  /** The mark the panel, the handles and the keys are about: the last one picked. */
  get selection(): Selection | null {
    return this.selected[this.selected.length - 1] ?? null;
  }

  /** Everything selected. Shift-click adds to it, a marquee fills it. */
  get selections(): readonly Selection[] {
    return this.selected;
  }

  isSelected(pageId: string, id: string): boolean {
    return this.selected.some((s) => s.pageId === pageId && s.id === id);
  }

  select(selection: Selection | null) {
    this.setSelection(selection ? [selection] : []);
  }

  selectMany(list: readonly Selection[]) {
    this.setSelection([...list]);
  }

  /** Shift-click: adds a mark to the selection, or takes it out again. */
  toggleSelected(selection: Selection) {
    const at = this.selected.findIndex((s) => s.pageId === selection.pageId && s.id === selection.id);
    this.setSelection(at >= 0 ? this.selected.filter((_, i) => i !== at) : [...this.selected, selection]);
  }

  /** Makes a mark the primary one (the last) without letting go of the others. */
  private makePrimary(selection: Selection) {
    const rest = this.selected.filter((s) => s.pageId !== selection.pageId || s.id !== selection.id);
    this.setSelection([...rest, selection]);
  }

  private setSelection(next: Selection[]) {
    const same = next.length === this.selected.length
      && next.every((s, i) => s.pageId === this.selected[i].pageId && s.id === this.selected[i].id);
    if (same) return;
    const before = this.selected;
    this.selected = next;
    const pages = new Set([...before, ...next].map((s) => s.pageId));
    this.viewer.redraw([...pages]);
    this.dispatchEvent(new CustomEvent('selectionchange'));
  }

  /** The marks of the selection that live on one page, as they are now. */
  private selectedAnnots(pageId?: string): Annot[] {
    const doc = this.doc;
    if (!doc) return [];
    return this.selected
      .filter((s) => !pageId || s.pageId === pageId)
      .map((s) => doc.annots(s.pageId).find((a) => a.id === s.id))
      .filter((a): a is Annot => !!a);
  }

  /** The ids on one page that are selected, for drawing a box round each. */
  selectedIds(pageId?: string): string[] {
    return this.selected.filter((s) => !pageId || s.pageId === pageId).map((s) => s.id);
  }

  /**
   * Lines the selected marks up on one edge, or on the middle, of the
   * selection's own box: the group stays where it is and only the marks
   * inside it move. Marks on another page line up within their own page's
   * group, because one page's coordinates say nothing about another's.
   */
  alignSelected(how: AlignHow): boolean {
    return this.shiftSelected((marks) => {
      if (marks.length < 2) return null;
      const box = unionBounds(marks);
      return marks.map((a): [Annot, number, number] => {
        const b = annotBounds(a);
        const dx = how === 'left' ? box.x - b.x
          : how === 'centre' ? box.x + (box.w - b.w) / 2 - b.x
            : how === 'right' ? box.x + box.w - b.x - b.w
              : 0;
        const dy = how === 'top' ? box.y - b.y
          : how === 'middle' ? box.y + (box.h - b.h) / 2 - b.y
            : how === 'bottom' ? box.y + box.h - b.y - b.h
              : 0;
        return [a, dx, dy];
      });
    });
  }

  /**
   * Spreads three or more marks so the gaps between them are equal, leaving
   * the two outermost where they are. Two marks have nowhere to spread to.
   */
  distributeSelected(axis: DistributeAxis): boolean {
    return this.shiftSelected((marks) => {
      if (marks.length < 3) return null;
      const along = axis === 'across';
      const boxes = marks.map((a) => annotBounds(a));
      const order = marks.map((_, i) => i).sort((i, j) => (along ? boxes[i].x - boxes[j].x : boxes[i].y - boxes[j].y));
      const first = boxes[order[0]];
      const last = boxes[order[order.length - 1]];
      const span = along ? last.x + last.w - first.x : last.y + last.h - first.y;
      const used = boxes.reduce((n, b) => n + (along ? b.w : b.h), 0);
      const gap = (span - used) / (marks.length - 1);
      const steps: [Annot, number, number][] = [];
      let cursor = along ? first.x : first.y;
      for (const i of order) {
        const b = boxes[i];
        const step = cursor - (along ? b.x : b.y);
        steps.push([marks[i], along ? step : 0, along ? 0 : step]);
        cursor += (along ? b.w : b.h) + gap;
      }
      return steps;
    });
  }

  /**
   * Moves marks as one undo step. The plan is made per page, from where each
   * mark is now, and returns where it should go.
   */
  private shiftSelected(plan: (marks: Annot[]) => [Annot, number, number][] | null): boolean {
    const doc = this.doc;
    if (!doc) return false;
    let moved = false;
    for (const [pageId, marks] of this.selectionByPage()) {
      const steps = plan(marks);
      if (!steps) continue;
      for (const [a, dx, dy] of steps) {
        if (!dx && !dy) continue;
        doc.updateAnnot(pageId, moveAnnot(a, dx, dy));
        moved = true;
      }
    }
    if (moved) doc.commit();
    return moved;
  }

  /** The selected marks of each page, in the order they were picked. */
  private selectionByPage(): [string, Annot[]][] {
    const doc = this.doc;
    const byPage = new Map<string, Annot[]>();
    if (!doc) return [];
    for (const s of this.selected) {
      const a = doc.annots(s.pageId).find((x) => x.id === s.id);
      // another app's mark cannot be moved, so it takes no part in a group move
      if (!a || a.type === 'other') continue;
      const list = byPage.get(s.pageId);
      if (list) list.push(a);
      else byPage.set(s.pageId, [a]);
    }
    return [...byPage];
  }

  selectedAnnot(): Annot | null {
    if (!this.selection || !this.doc) return null;
    return this.doc.annots(this.selection.pageId).find((a) => a.id === this.selection!.id) ?? null;
  }

  /** The annotation the options bar should describe: being edited, or selected. */
  activeAnnot(): { pageId: string; annot: Annot } | null {
    const doc = this.doc;
    if (!doc) return null;
    if (this.text.active) return doc.findAnnot(this.text.editingId);
    const a = this.selectedAnnot();
    return a ? { pageId: this.selection!.pageId, annot: a } : null;
  }

  /** Changes style for the current tool and anything selected or being edited. */
  applyStyle<K extends keyof ToolStyles>(group: K, patch: Partial<ToolStyles[K]>, options: { remember?: boolean; focus?: boolean } = {}) {
    // a font from inside one PDF means nothing to the next, so that kind of
    // choice changes the text in hand without becoming the default. Alignment
    // is the same: it belongs to the words of the box he chose it for, not to
    // the tool, so it never becomes the next box's edge
    const remembered = group === 'text' && 'align' in patch ? { ...patch, align: undefined } : patch;
    if (options.remember !== false) {
      Object.assign(this.styles[group], remembered);
      saveStyles(this.styles);
    }

    const doc = this.doc;
    const active = this.activeAnnot();
    if (doc && active) {
      const a = active.annot;
      let updated = { ...a, ...patch } as Annot;
      if (updated.type === 'stamp' && 'date' in patch) {
        // the tool remembers "with a date"; a stamp stores the date itself
        const want = (patch as { date?: boolean }).date;
        updated = { ...updated, date: want ? (a.type === 'stamp' && a.date) || stampDate() : null };
      }
      if (this.text.active) {
        this.text.restyle(patch as Partial<TextAnnot>, { focus: options.focus });
      } else if (styleGroupFor(a.type) === group) {
        doc.updateAnnot(active.pageId, updated);
        doc.commit();
      }
    }
    this.dispatchEvent(new CustomEvent('stylechange'));
  }

  /**
   * Changes how a selected link looks. Its border lives in one object on the
   * link, so it is not spread over the mark the way a colour is; and the same
   * choice becomes the border of the next link made.
   */
  setLinkBorder(patch: Partial<LinkBorder>): boolean {
    const doc = this.doc;
    const active = this.activeAnnot();
    if (!doc || active?.annot.type !== 'link') return false;
    Object.assign(this.styles.link, patch);
    saveStyles(this.styles);
    const link = active.annot;
    doc.updateAnnot(active.pageId, { ...link, border: { ...link.border, ...patch } });
    doc.commit();
    this.dispatchEvent(new CustomEvent('stylechange'));
    return true;
  }

  resetStyles() {
    this.styles = structuredClone(DEFAULT_STYLES);
    saveStyles(this.styles);
    this.dispatchEvent(new CustomEvent('stylechange'));
  }

  // --- the page's own objects (Edit object, E1) -----------------------------------

  /** The picked object, when it is on this page (the viewer draws its box). */
  objectSelectionFor(pageId: string): ObjectSelection | null {
    const sel = this.objectSelection;
    if (!sel || sel.pageId !== pageId) return null;
    return this.placedSelection(sel);
  }

  /** One picked object with its outline where the page draws it now. */
  private placedSelection(sel: ObjectSelection): ObjectSelection {
    // The outline follows the picture, not the file: a picture that has been
    // moved is a mark of its own, and the box the page used to draw it in is
    // no longer where it is (see whereItIs).
    const box = this.whereItIs(sel.pageId, sel.box);
    return box === sel.box ? sel : { ...sel, box };
  }

  /** Every picked object, each with the outline it should be drawn with. */
  placedSelections(): ObjectSelection[] {
    return this.objectSelections.map((s) => this.placedSelection(s));
  }

  /** Narrows what the Edit object tool can pick (All / Text / Images / Shapes / Shading). */
  setObjectFilter(filter: ObjectFilter) {
    if (this.objectFilter === filter) return;
    this.objectFilter = filter;
    this.setObjectSelection(null);
    this.dispatchEvent(new CustomEvent('objectfilter'));
  }

  private setObjectSelections(list: ObjectSelection[]) {
    this.objectSelections = list;
    this.setObjectSelection(list[list.length - 1] ?? null);
  }

  private setObjectSelection(selection: ObjectSelection | null) {
    const before = this.objectSelection?.pageId;
    this.objectSelection = selection;
    const pages = [before, selection?.pageId].filter((p): p is string => !!p);
    this.viewer.redraw([...new Set(pages)]);
    this.dispatchEvent(new CustomEvent('selectionchange'));
  }

  /**
   * The pictures the page draws, cached against the page itself: the same page
   * object keeps the same answer, and a new one (a display copy, say) does not.
   */
  private imageCache = new Map<string, { page: PDFPageProxy; objects: PageObject[] }>();

  /**
   * Reads a page's pictures before the pointer presses on one. A press cannot
   * start a drag until it knows what it pressed, and on a page carrying a photo
   * that read costs more than the redraw it enables.
   *
   * Called as the pointer moves over a page rather than as the page is drawn: a
   * hand reaches the picture over a few frames, which is enough, and pages
   * scrolled past without the pointer on them cost nothing. Reading every page
   * as it was drawn made scrolling a 300-page document about 9% slower.
   */
  warmImageScan(view: PageView) {
    if (!this.doc || (this.tool !== 'select' && this.tool !== 'object') || !view.pdfPage || !view.renderedKey) return;
    this.warmOnePage(view);
    // and the pages either side: a press that lands on the next page as it
    // scrolls in is then as quick as one on the page the pointer is on. Only
    // pages the viewer has already loaded, so this costs a read, not a render.
    const pages = this.doc.pages;
    const i = pages.findIndex((p) => p.id === view.ref.id);
    for (const j of [i - 1, i + 1]) {
      const near = j >= 0 && j < pages.length ? this.viewer.views.get(pages[j].id) : undefined;
      if (near?.pdfPage) this.warmOnePage(near);
    }
  }

  private warmOnePage(view: PageView) {
    if (!view.pdfPage) return;
    if (this.imageCache.get(view.ref.id)?.page === view.pdfPage) return;
    this.scanImages(view).catch(() => {
      // a page whose pictures cannot be read is one nothing can be picked on
    });
  }

  /**
   * The page's pictures, if they have already been read. Never waits: this is
   * what a press uses, so that picking a picture up and starting to drag it
   * happen in the same task as the press instead of a promise later.
   */
  private imagesNow(view: PageView): PageObject[] | null {
    const cached = this.imageCache.get(view.ref.id);
    return cached && cached.page === view.pdfPage ? cached.objects : null;
  }

  private scanImages(view: PageView): Promise<PageObject[]> {
    const pageId = view.ref.id;
    const cached = this.imageCache.get(pageId);
    if (cached && cached.page === view.pdfPage) return Promise.resolve(cached.objects);
    if (!view.pdfPage) return Promise.resolve([]);
    const page = view.pdfPage;
    return scanPageDrawn(page).then((objects) => {
      const images = objects.filter((o) => o.kind === 'image');
      this.imageCache.set(pageId, { page, objects: images });
      return images;
    });
  }

  /**
   * The page's objects changed under the tool: forget them, and read them
   * again at once while the tool is in hand. A cold scan is what makes the
   * next press draw a box instead of lifting what is under it.
   */
  private forgetObjects(pageId: string) {
    this.objectCache.delete(pageId);
    if (this.tool !== 'object') return;
    const view = this.viewer.views.get(pageId);
    if (view) void this.scanObjects(view);
  }

  private scanObjects(view: PageView): Promise<PageObject[]> {
    const pageId = view.ref.id;
    const cached = this.objectCache.get(pageId);
    if (cached) return Promise.resolve(this.withoutDeleted(pageId, cached));
    if (!view.pdfPage) return Promise.resolve([]);
    return scanPageObjects(view.pdfPage).then((objects) => {
      this.objectCache.set(pageId, objects);
      return this.withoutDeleted(pageId, objects);
    });
  }

  /**
   * The objects a click can still pick: what a delete has already taken out of
   * the page is not there to pick any more. Without this, pressing the place a
   * deleted object came from drew its selection box again, round a patch of
   * empty page - a box round nothing, which looks like the delete failed.
   * A delete can be in pieces (it is cut around the pictures it overlaps), so
   * an object counts as gone when every part of it is under some piece.
   */
  private withoutDeleted(pageId: string, objects: PageObject[]): PageObject[] {
    const doc = this.doc;
    if (!doc) return objects;
    const covers = doc.annots(pageId).filter((a) => a.type === 'redact' && a.objectDelete) as unknown as
      { x: number; y: number; w: number; h: number; objectMove?: { dx: number; dy: number } }[];
    if (!covers.length) return objects;
    // A shape he has moved is not where the file draws it any more: its cover
    // carries the distance, and the object is at the new place from then on.
    // Without this the old box is all that is left, it sits under its own cover,
    // and the shape cannot be picked again until the file is saved and reopened.
    const moves = covers.filter((a) => a.objectMove);
    if (moves.length) {
      const near = (a: number, b: number) => Math.abs(a - b) <= 1;
      objects = objects.map((o) => {
        const m = moves.find((c) => near(c.x, o.box.x - 0.25) && near(c.y, o.box.y - 0.25)
          && near(c.w, o.box.w + 0.5) && near(c.h, o.box.h + 0.5));
        return m ? { ...o, box: { x: o.box.x + m.objectMove!.dx, y: o.box.y + m.objectMove!.dy, w: o.box.w, h: o.box.h } } : o;
      });
    }
    const boxes = covers.filter((a) => !a.objectMove);
    if (!boxes.length) return objects;
    // the part of an object another picture covers is not on screen at all, so
    // it does not have to be under a delete box: the band runs behind the photo
    const pictures = objects.filter((o) => o.kind === 'image');
    const gone = (o: PageObject): boolean => {
      const b = o.box;
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps; j++) {
          const x = b.x + (b.w * i) / steps;
          const y = b.y + (b.h * j) / steps;
          const hidden = pictures.some((p) => p !== o && p.opIndex > o.opIndex
            && x >= p.box.x && x <= p.box.x + p.box.w && y >= p.box.y && y <= p.box.y + p.box.h);
          if (hidden) continue;
          const inside = boxes.some((a) => x >= a.x - 0.01 && x <= a.x + a.w + 0.01 && y >= a.y - 0.01 && y <= a.y + a.h + 0.01);
          if (!inside) return false;
        }
      }
      return true;
    };
    return objects.filter((o) => !gone(o));
  }

  /** Picks the smallest object under the pointer, of the kinds the filter shows. */
  private pickObject(view: PageView, ux: number, uy: number) {
    void this.scanObjects(view).then((objects) => {
      if (this.tool !== 'object') return;
      const hit = objectAt(objects, ux, uy, this.objectFilter, this.tolerance());
      // the box drawn before the scan landed was over an object after all: the
      // pick wins, and the box goes without selecting anything
      const box = this.drag;
      if (hit && box?.kind === 'marquee' && box.view === view && !box.moved) {
        box.el.remove();
        this.drag = null;
      }
      this.setObjectSelection(hit ? {
        pageId: view.ref.id, kind: hit.kind, box: this.whereItIs(view.ref.id, hit.box), unavailable: !!hit.unavailable, image: hit.image,
      } : null);
    });
  }

  /**
   * Where to draw the outline for a picture the page draws: the box it is at
   * now, not the one the file has it in. A picture that has been moved is a
   * mark of its own, and an outline drawn round the file's old box would sit
   * beside it instead of round it - which is what a person sees the moment they
   * drop a picture.
   */
  private whereItIs(pageId: string, box: { x: number; y: number; w: number; h: number }) {
    const marks = this.doc?.annots(pageId) ?? [];
    const same = (a: number, b: number) => Math.abs(a - b) <= 0.5;
    for (const a of marks) {
      if (a.type !== 'image' || !a.native) continue;
      if (!same(a.native.x, box.x) || !same(a.native.y, box.y) || !same(a.native.w, box.w) || !same(a.native.h, box.h)) continue;
      return { x: a.x, y: a.y, w: a.w, h: a.h };
    }
    return box;
  }

  /** Tab / Shift+Tab: the next object of the shown kinds on the picked page. */
  private cycleObject(view: PageView, delta: 1 | -1) {
    void this.scanObjects(view).then((objects) => {
      if (this.tool !== 'object') return;
      const from = this.objectSelection?.pageId === view.ref.id ? this.objectSelection : null;
      const next = stepObject(objects, this.objectFilter, from, delta);
      this.setObjectSelection(next ? { pageId: view.ref.id, kind: next.kind, box: next.box, unavailable: !!next.unavailable, image: next.image } : null);
    });
  }

  /**
   * A click on a picture the PDF itself drew: it becomes an ordinary image mark
   * that the save moves for real, so the file keeps its own bytes and nothing
   * under the picture is touched (see exporter.ts).
   */
  private pickPageImage(view: PageView, ux: number, uy: number, pointerId: number): boolean {
    const doc = this.doc;
    if (!doc) return false;
    // A press has to become a drag in the same task as the press, or a drag
    // that follows it reads as the app ignoring the press. The pictures are
    // read ahead of the press (warmImageScan), so this is the usual way in:
    // no promise stands between the press and the picture moving.
    const ready = this.imagesNow(view);
    if (ready) return this.startPictureDrag(view, ux, uy, pointerId, ready);
    // A page whose pictures have not been read yet: the press still works, and
    // the drag begins the moment the read lands, without a second press.
    void this.scanImages(view).then((objects) => {
      if (!this.doc || (this.tool !== 'select' && this.tool !== 'object')) return;
      this.startPictureDrag(view, ux, uy, pointerId, objects);
    });
    return false;
  }

  /**
   * What a press with the Edit object tool lifts, once it has travelled far
   * enough to be a drag. A text object becomes a mark carrying its words, a
   * picture is lifted as a picture, and a shape or a shading is left alone:
   * nothing the app can draw holds a vector path, so there is no mark to lift
   * it into (see the object panel's own words).
   */
  private liftUnderPointer(view: PageView, ux: number, uy: number, pointerId: number) {
    // the page's objects as the tool can still pick them: a shape he has moved
    // is at its new place, not at the box the file draws it in
    const raw = this.objectCache.get(view.ref.id);
    const objects = raw ? this.withoutDeleted(view.ref.id, raw) : null;
    const hit = objects ? objectAt(objects, ux, uy, this.objectFilter, this.tolerance()) : null;
    // nothing under the press: the box stays a box, and this drag keeps drawing it
    if (!hit) return;
    // something is being lifted, so the box drawn on the press was over an
    // object after all: it goes, and the object is what the drag is about
    const box = this.drag;
    if (box?.kind === 'marquee' && box.view === view) {
      box.el.remove();
      this.drag = null;
    }
    if (hit?.kind === 'text') {
      this.liftTextObject(view, ux, uy, pointerId);
      return;
    }
    if (hit && hit.kind === 'shape') {
      this.liftShapeObject(view, hit, ux, uy, pointerId);
      return;
    }
    if (hit && hit.kind !== 'image') {
      // a shading: picked, not moved, and nothing is lifted from the page
      // under it either
      this.pick = null;
      return;
    }
    this.pickPageImage(view, ux, uy, pointerId);
  }

  /**
   * A shape carried under the pointer is drawn from a cut-out of the page. Cut
   * from the screen it is only as sharp as the screen, and stretched back to the
   * shape's own size it looks like a wash of itself. This draws the page again
   * at 150 dpi and cuts the shape out of that instead, so what he drags looks
   * like the shape he picked.
   */
  private sharpenCarry(view: PageView, annot: ImageAnnot) {
    const doc = this.doc;
    const page = view.pdfPage;
    const vp0 = view.viewport;
    if (!doc || !page || !vp0 || annot.type !== 'image') return;
    const asset = annot.asset;
    const at = { x: annot.x, y: annot.y, w: annot.w, h: annot.h };
    const sharp = 150 / 72;
    const k = sharp / vp0.scale;
    const vp = page.getViewport({ scale: sharp });
    const full = document.createElement('canvas');
    full.width = Math.max(1, Math.round(vp.width));
    full.height = Math.max(1, Math.round(vp.height));
    const ctx = full.getContext('2d');
    if (!ctx) return;
    void page.render({ canvas: full, canvasContext: ctx, viewport: vp }).promise.then(() => {
      if (this.doc !== doc) return;
      const [x0, y0] = vp0.convertToViewportPoint(at.x, at.y + at.h);
      const [x1, y1] = vp0.convertToViewportPoint(at.x + at.w, at.y);
      const sx = Math.min(x0, x1) * k, sy = Math.min(y0, y1) * k;
      const sw = Math.abs(x1 - x0) * k, sh = Math.abs(y1 - y0) * k;
      if (sw < 1 || sh < 1) return;
      const out = document.createElement('canvas');
      out.width = Math.round(sw);
      out.height = Math.round(sh);
      const octx = out.getContext('2d');
      if (!octx) return;
      octx.drawImage(full, sx, sy, sw, sh, 0, 0, out.width, out.height);
      if (!doc.images.has(asset)) return;
      doc.images.set(asset, out);
      this.viewer.redraw([view.ref.id]);
    }).catch(() => { /* the screen cut stays */ });
  }

  /**
   * Lifts the shape under the point into a mark that can be moved, the way a
   * line of words is lifted: the shape's own pixels are cut out of the page and
   * carried by the mark, and a box that takes the shape's own path out keeps
   * the original off the page and out of the file. Nothing else on the page is
   * touched, however much of it lies inside the shape's box.
   */
  private liftShapeObject(view: PageView, hit: PageObject, ux: number, uy: number, pointerId: number) {
    const doc = this.doc;
    if (!doc || hit.unavailable) {
      this.pick = null;
      return;
    }
    const at = hit.box;
    // Not a native mark: the page has no picture here to move in the file. The
    // shape leaves as its own path, and what the mark carries is a picture of
    // it, cut from the page, drawn where he drops it.
    const annot: ImageAnnot = {
      id: newId('img'), type: 'image', x: at.x, y: at.y, w: at.w, h: at.h, angle: doc.displayRotation(view.ref),
      asset: newId('img'),
    };
    const cut = this.cutOut(view, at);
    if (cut) doc.images.set(annot.asset, cut);
    this.sharpenCarry(view, annot);
    const cover = newId('obj');
    annot.shapeCover = cover;
    doc.addAnnot(view.ref.id, annot);
    // the shape leaves the page and the file as its own path, and only that
    // one: the words and pictures printed on it stay
    const pad = 0.25;
    doc.addAnnot(view.ref.id, {
      id: cover, type: 'redact', x: at.x - pad, y: at.y - pad, w: at.w + pad * 2, h: at.h + pad * 2,
      color: '#ffffff', objectDelete: true, objectKind: 'shape',
    });
    this.select({ pageId: view.ref.id, id: annot.id });
    this.drag = { kind: 'move', view, original: annot, start: [ux, uy], moved: false };
    try {
      this.viewer.container.setPointerCapture(pointerId);
    } catch {
      // the pointer has gone already
    }
  }

  /**
   * Lifts a line of the page's own words into a mark that can be moved: the
   * same replacement the text editor builds, plus the deletion box that keeps
   * the original words out of the file. The words are read asynchronously, so
   * the press becomes a drag when they land; a press whose words never arrive
   * leaves nothing behind.
   */
  private liftTextObject(view: PageView, ux: number, uy: number, pointerId: number) {
    const doc = this.doc;
    if (!doc) return;
    void textRuns(view).then(async (runs) => {
      if (!this.doc || this.doc !== doc || this.tool !== 'object' || this.drag) {
        this.pick = null;
        return;
      }
      const run = runAt(runs, ux, uy, this.tolerance());
      if (!run) {
        this.pick = null;
        return;
      }
      const annot = await replacementFor(this.viewer, view, run);
      // reading the line's colours can draw the page off screen at a small
      // zoom, so the press may have been let go, or the tool changed, while
      // that was happening: nothing should land on the page then
      if (!this.doc || this.doc !== doc || this.tool !== 'object' || this.drag) {
        this.pick = null;
        return;
      }
      doc.addAnnot(view.ref.id, annot);
      // the original words have to leave the page as well as the file, or they
      // stay where they were while the copy moves away from them
      const cover = runBox(run);
      // a hair wider, to catch an edge that falls a fraction outside the box;
      // any wider and it would reach the line above at single spacing
      const pad = 0.25;
      doc.addAnnot(view.ref.id, {
        id: newId('obj'), type: 'redact', x: cover.x - pad, y: cover.y - pad, w: cover.w + pad * 2, h: cover.h + pad * 2,
        color: '#ffffff', objectDelete: true,
      });
      this.select({ pageId: view.ref.id, id: annot.id });
      this.drag = { kind: 'move', view, original: annot, start: [ux, uy], moved: false };
      try {
        this.viewer.container.setPointerCapture(pointerId);
      } catch {
        // the pointer has gone already
      }
    });
  }

  /** Lifts the page's own picture under the point into a mark, and drags it. */
  private startPictureDrag(view: PageView, ux: number, uy: number, pointerId: number, objects: readonly PageObject[]): boolean {
    const doc = this.doc;
    if (!doc) return false;
    const hit = objectAt(objects, ux, uy, 'image', this.tolerance());
    if (!hit || hit.unavailable) {
      this.pick = null;
      return false;
    }
    // a box drawn on the press before the picture scan landed was over a
    // picture after all: the picture wins and the box goes, or a drag on a
    // picture would leave a selection box behind instead of moving it
    const box = this.drag;
    if (box?.kind === 'marquee' && box.view === view && !box.moved) {
      box.el.remove();
      this.drag = null;
    }
    const at = hit.box;
    // the picture as the page draws it, so the page can be drawn again
    // without it while the drag is live (Viewer.setHidden)
    const hidden: HiddenPicture = { box: at, widthPx: hit.image?.widthPx, heightPx: hit.image?.heightPx };
    const annot: ImageAnnot = {
      // the mark's own picture is a cut-out of the page, kept under this name
      // while it is dragged (see cutOut); nothing else is stored for it
      id: newId('img'), type: 'image', x: at.x, y: at.y, w: at.w, h: at.h, angle: doc.displayRotation(view.ref),
      asset: newId('img'), native: { x: at.x, y: at.y, w: at.w, h: at.h },
    };
    doc.addAnnot(view.ref.id, annot);
    // A click that picks a picture up is not a change to the document, so it
    // is not an undo step of its own: the mark is recorded with whatever the
    // click leads to (a replace, a turn), or with the next edit, and undoing
    // straight after a click takes back the last real change instead of
    // stepping over a lift that did nothing. The Edit object tool records it
    // with the move, on release, so one gesture is one step there too.
    this.select({ pageId: view.ref.id, id: annot.id });
    // The press that picked it up is still down. Until now that press only
    // selected the picture and the drag that followed did nothing, which
    // reads as the app ignoring the first drag: carry on into the move.
    const pick = this.pick;
    this.pick = null;
    // Select picks the picture up so it can be acted on, but does not drag it:
    // moving is the Edit object tool's job. A press that started selecting the
    // page's words keeps selecting them.
    // the picture was taken: a press that lifted one starts nothing else,
    // even when the tool that lifted it does not go on to drag it
    if (this.tool !== 'object' || this.selectingText) return true;
    if (!pick || pick.pointerId !== pointerId || this.doc !== doc) return true;
    this.drag = { kind: 'move', view, original: annot, start: [pick.ux, pick.uy], moved: false, hidden };
    try {
      this.viewer.container.setPointerCapture(pointerId);
    } catch {
      // the pointer has gone already: nothing to drag
    }
    return true;
  }

  /**
   * The picture as it looks on screen right now, cut out of the page. Only for
   * showing it while it's dragged: the file keeps its own pixels.
   */
  private cutOut(view: PageView, box: { x: number; y: number; w: number; h: number }): HTMLCanvasElement | null {
    const vp = view.viewport;
    if (!vp) return null;
    const [x0, y0] = vp.convertToViewportPoint(box.x, box.y + box.h);
    const [x1, y1] = vp.convertToViewportPoint(box.x + box.w, box.y);
    const source = view.base.width ? view.base : view.preview;
    const r = source.width / (vp.width || source.width || 1);
    const left = Math.round(Math.min(x0, x1) * r);
    const top = Math.round(Math.min(y0, y1) * r);
    const width = Math.max(1, Math.round(Math.abs(x1 - x0) * r));
    const height = Math.max(1, Math.round(Math.abs(y1 - y0) * r));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    try {
      context.drawImage(source, left, top, width, height, 0, 0, width, height);
    } catch {
      return null;
    }
    return canvas;
  }

  /**
   * Keeps the picture under the pointer while a picture the page drew is moved:
   * until the page is drawn again with it in its new place (projections.ts),
   * the page still shows it where the file has it.
   */
  private holdPicture(view: PageView, annot: Annot) {
    if (annot.type !== 'image' || !annot.native) return;
    const doc = this.doc;
    if (!doc) return;
    let cut = this.cutOuts.get(annot.asset);
    if (!cut) {
      const made = this.cutOut(view, annot);
      if (!made) return;
      cut = made;
      this.cutOuts.set(annot.asset, cut);
    }
    doc.images.set(annot.asset, cut);
  }

  /**
   * Keeps the composite up after the drop until the page draws the picture in
   * its new place itself (projections.ts), so nothing flashes between the two.
   */
  private holdComposite(view: PageView) {
    const key = view.renderedKey;
    const until = performance.now() + 4000;
    const step = () => {
      if (!this.dragComposite.state().up) return;
      if (view.renderedKey !== key || performance.now() > until) {
        this.dragComposite.stop();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * The page draws the picture itself again, so the copy cut out of it can go.
   * With no source given, only copies whose mark has gone.
   */
  forgetPictures(srcId?: string, pageId?: string) {
    const doc = this.doc;
    for (const assetId of [...this.cutOuts.keys()]) {
      const mark = this.markWithAsset(assetId);
      const stale = !mark
        || (srcId !== undefined && doc?.pages.find((p) => p.id === mark.pageId)?.src === srcId)
        || (pageId !== undefined && mark.pageId === pageId);
      if (!stale) continue;
      this.cutOuts.delete(assetId);
      doc?.images.delete(assetId);
    }
  }

  /**
   * Four small grips on the corners of the box being typed in, so Add text can
   * make it wider or narrower without switching to Select. They are only there
   * while the text tool has a box open: a box that is merely selected or hovered
   * gets nothing, and neither does a box open under another tool.
   *
   * They sit on the corners, half over the words' box, the way the same box's
   * handles look in Select: the two on one end widen from that end, so a corner
   * says which end is being held.
   */
  layoutGrips() {
    const doc = this.doc;
    const at = this.text.active ? doc?.findAnnot(this.text.editingId) : null;
    const view = at && this.viewer.views.get(at.pageId);
    const editable = at && (at.annot.type === 'text' || at.annot.type === 'replace');
    // the Textbox tool opens the same kind of box as Add text, so it gets the
    // same squares and the same frame while it is being typed in
    if (!doc || !at || !view?.viewport || !editable || (this.tool !== 'text' && this.tool !== 'textbox')) {
      this.hideGrips();
      return;
    }
    if (!this.grips) {
      const make = (index: number, corner: string) => {
        const el = document.createElement('div');
        el.className = `text-grip text-grip-${corner}`;
        el.setAttribute('role', 'slider');
        el.setAttribute('aria-label', t(index === 1 || index === 3 || index === 5 ? 'Widen the text box' : 'Resize the text box'));
        el.addEventListener('pointerdown', (e) => this.startGripDrag(e, index));
        return el;
      };
      // eight, as Select draws them: four corners and four edge middles
      this.grips = {
        tl: make(0, 'tl'), tr: make(1, 'tr'), bl: make(2, 'bl'), br: make(3, 'br'),
        top: make(4, 'top'), right: make(5, 'right'), bottom: make(6, 'bottom'), left: make(7, 'left'),
      };
    }
    const bounds = annotBounds(at.annot);
    this.placeGrips(view, bounds);
  }

  /**
   * Puts the eight squares on the corners and edge middles of a box. They are
   * placed from the box they belong to, so the same call draws them on the
   * shape a drag is about to give the box (see showResizeGhost).
   */
  private placeGrips(view: PageView, bounds: Box) {
    const grips = this.grips;
    if (!grips) return;
    // the square's own size, from the same token the page draws its squares
    // with, so a square is centred on the line however big the design makes it
    const tokens = getComputedStyle(document.documentElement);
    const square = parseFloat(tokens.getPropertyValue('--box-square')) || 6;
    // the same two numbers the page's own squares use: how far a square sits
    // from the line, and whether there are four or eight of them
    const apart = parseFloat(tokens.getPropertyValue('--box-square-offset')) || 0;
    const four = tokens.getPropertyValue('--box-handles').trim() === 'four';
    // the box's corners, in CSS pixels, with the square centred on each: a
    // square that is part of the line, not a chip floating beside it
    const corner = (x: number, y: number) => {
      const [lx, ly] = this.viewer.toLocal(view, x, y);
      const dx = x > bounds.x + bounds.w / 2 + 0.01 ? 1 : x < bounds.x + bounds.w / 2 - 0.01 ? -1 : 0;
      // the box's y counts up the page and the screen's counts down it, so the
      // vertical step is taken the other way round: without this the top and
      // bottom squares moved inside the box
      const dy = y > bounds.y + bounds.h / 2 + 0.01 ? -1 : y < bounds.y + bounds.h / 2 - 0.01 ? 1 : 0;
      return { left: `${lx - square / 2 + dx * apart}px`, top: `${ly - square / 2 + dy * apart}px` };
    };
    const midX = bounds.x + bounds.w / 2;
    const midY = bounds.y + bounds.h / 2;
    Object.assign(grips.tl.style, corner(bounds.x, bounds.y + bounds.h));
    Object.assign(grips.tr.style, corner(bounds.x + bounds.w, bounds.y + bounds.h));
    Object.assign(grips.bl.style, corner(bounds.x, bounds.y));
    Object.assign(grips.br.style, corner(bounds.x + bounds.w, bounds.y));
    Object.assign(grips.top.style, corner(midX, bounds.y + bounds.h));
    Object.assign(grips.right.style, corner(bounds.x + bounds.w, midY));
    Object.assign(grips.bottom.style, corner(midX, bounds.y));
    Object.assign(grips.left.style, corner(bounds.x, midY));
    // corners only when the design says four
    for (const name of ['top', 'right', 'bottom', 'left']) grips[name].style.display = four ? 'none' : '';
    for (const el of Object.values(grips)) if (el.parentElement !== view.overlay) view.overlay.append(el);
    // the line the squares sit on, on the same rect and in the same frame
    if (!this.boxFrame) {
      this.boxFrame = document.createElement('div');
      this.boxFrame.className = 'text-box-frame';
    }
    const frame = this.boxFrame;
    if (frame.parentElement !== view.overlay) view.overlay.append(frame);
    const [fx0, fy0] = this.viewer.toLocal(view, bounds.x, bounds.y + bounds.h);
    const [fx1, fy1] = this.viewer.toLocal(view, bounds.x + bounds.w, bounds.y);
    const left = Math.round(Math.min(fx0, fx1)), top = Math.round(Math.min(fy0, fy1));
    Object.assign(frame.style, {
      left: `${left}px`, top: `${top}px`,
      width: `${Math.round(Math.max(fx0, fx1)) - left}px`,
      height: `${Math.round(Math.max(fy0, fy1)) - top}px`,
    });
  }

  private hideGrips() {
    for (const el of Object.values(this.grips ?? {})) el.remove();
    this.boxFrame?.remove();
  }

  /**
   * The shape the box is about to take, drawn where it will be. It is an
   * outline and nothing more: the words stay exactly where they are until the
   * pointer comes up, the way a moved object keeps its size until it lands.
   */
  private showResizeGhost(view: PageView, annot: Annot) {
    const bounds = annotBounds(annot);
    const [ax, ay] = this.viewer.toLocal(view, bounds.x, bounds.y + bounds.h);
    const [bx, by] = this.viewer.toLocal(view, bounds.x + bounds.w, bounds.y);
    let el = this.resizeGhost;
    if (!el) {
      el = document.createElement('div');
      el.className = 'text-resize-ghost';
      this.resizeGhost = el;
    }
    if (el.parentElement !== view.overlay) view.overlay.append(el);
    // whole pixels, each edge on its own: half a pixel of offset reads as a
    // second line beside the box's own, all the way through the drag
    const left = Math.round(Math.min(ax, bx)), top = Math.round(Math.min(ay, by));
    const right = Math.round(Math.max(ax, bx)), bottom = Math.round(Math.max(ay, by));
    Object.assign(el.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    });
    // the squares ride along with the outline, so the box he is dragging looks
    // like the box he will get - but only while a box is being typed in: in
    // Select they belong to the page's own drawing, and appending them here
    // left a second set of squares behind after Escape
    if (this.text.active) this.placeGrips(view, bounds);
  }

  /**
   * Where the marks being dragged will land: an outline at the pointer for each
   * one, and a veil over the place it still occupies. Nothing in the document
   * moves until the pointer comes up (settleMove), because a mark that redraws
   * itself frame by frame is the page chasing the pointer, and he asked for the
   * opposite: the picture stays put, the outline shows where it will go.
   */
  private showMoveGhost(view: PageView, originals: readonly Annot[], targets: readonly Annot[]) {
    for (let i = 0; i < targets.length; i++) {
      let ghost = this.moveGhosts[i];
      if (!ghost) {
        ghost = document.createElement('div');
        ghost.className = 'mark-move-ghost';
        this.moveGhosts[i] = ghost;
      }
      let veil = this.moveVeils[i];
      if (!veil) {
        veil = document.createElement('div');
        veil.className = 'mark-move-veil';
        this.moveVeils[i] = veil;
      }
      // A picture the page drew, or a shape carried out of the page, is the
      // only copy on screen while it is dragged: the page has stopped drawing
      // its own. Dimming the place it left with a white veil would put a tint
      // over the very thing he is moving, and a pale patch where it came from.
      const carried = originals[i].type === 'image'
        && !!((originals[i] as ImageAnnot).native || (originals[i] as ImageAnnot).shapeCover);
      if (carried) veil.remove();
      else this.placeFrame(veil, view, originals[i]);
      this.placeFrame(ghost, view, targets[i]);
    }
    // a smaller drag after a larger one leaves nothing behind
    for (const extra of this.moveGhosts.splice(targets.length)) extra.remove();
    for (const extra of this.moveVeils.splice(targets.length)) extra.remove();
  }

  /** One overlay box where the mark is, on whole pixels so it does not shimmer. */
  private placeFrame(el: HTMLDivElement, view: PageView, annot: Annot) {
    const bounds = annotBounds(annot);
    const [ax, ay] = this.viewer.toLocal(view, bounds.x, bounds.y + bounds.h);
    const [bx, by] = this.viewer.toLocal(view, bounds.x + bounds.w, bounds.y);
    if (el.parentElement !== view.overlay) view.overlay.append(el);
    const left = Math.round(Math.min(ax, bx)), top = Math.round(Math.min(ay, by));
    const right = Math.round(Math.max(ax, bx)), bottom = Math.round(Math.max(ay, by));
    Object.assign(el.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    });
  }

  private clearMoveGhost() {
    for (const el of [...this.moveGhosts, ...this.moveVeils]) el.remove();
    this.moveGhosts = [];
    this.moveVeils = [];
  }

  private clearResizeGhost() {
    this.resizeGhost?.remove();
    this.resizeGhost = null;
    this.resizeTarget = null;
    // a ghost that moved the overlay's squares has to put them back where the
    // box really is, or take them away when no box is open
    this.layoutGrips();
  }

  /**
   * A press on a grip resizes the box the same way Select does, and leaves the
   * typing session open: the caret goes back where it was when the grip is let
   * go. While the grip is held the box does not take the new shape; an outline
   * follows the pointer and the words stay in one place, so a drag never
   * re-wraps them frame by frame. The release is what settles it.
   */
  private startGripDrag(e: PointerEvent, index: number) {
    const doc = this.doc;
    const at = doc?.findAnnot(this.text.editingId);
    const view = at && this.viewer.views.get(at.pageId);
    if (!doc || !at || !view?.viewport) return;
    e.preventDefault();
    e.stopPropagation();
    // what has been typed so far is one step of its own, so undoing the resize
    // afterwards puts the width back and leaves the words alone
    doc.commit();
    this.text.rememberCaret();
    this.gripFrom = at.annot;
    this.select({ pageId: at.pageId, id: at.annot.id });
    this.drag = { kind: 'handle', view, original: at.annot, index };
    this.viewer.container.setPointerCapture(e.pointerId);
  }

  /** Escape during a grip drag: the box goes back the way it was, typing carries on. */
  private cancelGripDrag(): boolean {
    if (!this.gripFrom || this.drag?.kind !== 'handle') return false;
    const doc = this.doc;
    const at = doc?.findAnnot(this.text.editingId);
    this.clearResizeGhost();
    if (doc && at) doc.updateAnnot(at.pageId, this.gripFrom);
    this.drag = null;
    this.gripFrom = null;
    this.text.layout();
    this.layoutGrips();
    this.text.refocus();
    return true;
  }

  /**
   * Escape in the middle of a drag: the object goes back exactly where it was
   * and the gesture leaves nothing behind — no half-finished box, no undo step
   * to clear away afterwards, no file that counts as changed. The marks that
   * move are put back as they were found rather than the whole document being
   * rolled back, so an edit made just before the drag is not lost with it.
   *
   * The drags that add something new (a box, a line, a marquee, a crop) are
   * dropped the way an interrupted one is; a stroke already written is kept,
   * as it is when the system interrupts the pen.
   */
  private cancelDragInProgress(): boolean {
    const drag = this.drag;
    if (!drag || drag.kind === 'pan') return false;
    // a grip on a box being typed in is the text editor's to put back: it has a
    // caret to restore too, and its own Escape (cancelGripDrag)
    if (this.gripFrom) return false;
    const doc = this.doc;
    const pageId = drag.view.ref.id;
    this.dropQueuedDrag();
    if (drag.kind === 'handle' && this.resizeTarget) {
      // nothing was applied while the outline was following the pointer
      this.clearResizeGhost();
    } else if (drag.kind === 'move' || drag.kind === 'move-many') {
      // a moved mark never left its place, so there is nothing to put back
      this.clearMoveGhost();
      // The picture is a mark of its own now, and the object selection still
      // names the box the page used to draw it in: the outline it draws would
      // sit beside the picture instead of round it. It goes where the mark is.
      const picked = this.objectSelection;
      if (picked && picked.pageId === pageId) {
        // one mark moved on its own, or a whole group: either way the box the
        // page drew the picture in is the one that has to follow it
        const originals = drag.kind === 'move' ? [drag.original] : drag.originals;
        const moved = doc?.annots(pageId).find((a) => originals.some((o) => o.id === a.id));
        if (moved && moved.type === 'image') {
          this.setObjectSelection({ ...picked, box: { x: moved.x, y: moved.y, w: moved.w, h: moved.h } });
        }
      }
    } else if (drag.kind === 'handle' || drag.kind === 'turn') {
      doc?.updateAnnot(pageId, drag.original);
    } else {
      this.cancelDrag();
      return true;
    }
    this.drag = null;
    this.pick = null;
    this.liftOnMove = null;
    this.dragComposite.stop();
    turnGuide.active = false;
    this.viewer.endLive();
    this.viewer.container.classList.remove('panning');
    return true;
  }

  /**
   * A dropped picture stays a layer where it was dropped: the page keeps
   * drawing itself without it and the mark keeps drawing it, the way a PDF
   * viewer keeps its content and its objects apart. Nothing waits for the page
   * to be redrawn, so the drop is finished the moment the button comes up.
   *
   * The page takes the picture back when it has been drawn with it in its new
   * place (projections.ts, from the change handler). Dropped back where the
   * file has it, it takes it back at once: there is nothing to wait for.
   */
  private settleHidden(drag: Extract<Drag, { kind: 'move' }>) {
    if (!drag.hidden) return;
    const pageId = drag.view.ref.id;
    const a = this.doc?.annots(pageId).find((x) => x.id === drag.original.id);
    const img = a && a.type === 'image' ? a : null;
    const native = img?.native ?? null;
    const back = !img || (!!native &&
      Math.abs(img.x - native.x) < 0.5 && Math.abs(img.y - native.y) < 0.5 &&
      Math.abs(img.w - native.w) < 0.5 && Math.abs(img.h - native.h) < 0.5);
    if (!back) {
      // The mark keeps the picture now, so the page stops drawing its own copy
      // at once: until it does, the picture is on screen twice, once where it
      // came from and once where it was dropped, and that half second is what
      // the drag feels like a copy rather than a move.
      this.viewer.setHidden(pageId, drag.hidden);
      return;
    }
    this.viewer.setHidden(pageId, null);
    this.forgetPictures(pageId);
  }

  private markWithAsset(assetId: string): { pageId: string; annot: Annot } | null {
    const doc = this.doc;
    if (!doc) return null;
    for (const page of doc.pages) {
      const found = doc.annots(page.id).find((a) => a.type === 'image' && a.native && a.asset === assetId);
      if (found) return { pageId: page.id, annot: found };
    }
    return null;
  }


  /**
   * Drops the marks that move the page's own picture at this box.
   *
   * Deleting or replacing that picture puts a box in the file that strips it
   * out. A mark that also moves it would send the save a move for a picture the
   * file no longer draws where the move says, and the save refuses the whole
   * file rather than write something it cannot honour. The delete or the
   * replacement wins, so those marks go with it.
   */
  private dropMovesFor(pageId: string, box: Box): void {
    const doc = this.doc;
    if (!doc) return;
    const same = (a: number, b: number) => Math.abs(a - b) <= 0.5;
    for (const a of doc.annots(pageId)) {
      if (a.type !== 'image' || !a.native) continue;
      const at = a.native;
      if (!same(at.x, box.x) || !same(at.y, box.y) || !same(at.w, box.w) || !same(at.h, box.h)) continue;
      doc.removeAnnot(pageId, a.id);
    }
  }

  /**
   * Deletes the picked native object for real: an invisible redaction box over
   * it makes the save strip what is underneath out of the file (see
   * exporter.ts redactionJobs). An ordinary annotation, so undo works.
   */
  deleteObject(): boolean {
    const sel = this.objectSelection;
    const doc = this.doc;
    if (!sel || !doc) return false;
    this.addObjectDeleteBoxes(sel);
    // a picture move on this object goes too: the object is gone from the file
    this.dropMovesFor(sel.pageId, sel.box);
    doc.commit();
    this.forgetObjects(sel.pageId);
    this.setObjectSelections([]);
    return true;
  }

  /**
   * Delete for everything a box caught: one box per object, and one undo step
   * for the lot, so deleting ten lines of text is a single Ctrl+Z.
   */
  deleteObjects(): boolean {
    const doc = this.doc;
    if (!doc || !this.objectSelections.length) return false;
    for (const sel of this.objectSelections) {
      this.addObjectDeleteBoxes(sel);
      this.dropMovesFor(sel.pageId, sel.box);
      this.forgetObjects(sel.pageId);
    }
    doc.commit();
    this.setObjectSelections([]);
    return true;
  }

  /** The delete boxes one picked object needs, added and not yet committed. */
  private addObjectDeleteBoxes(sel: ObjectSelection) {
    const doc = this.doc;
    if (!doc) return;
    // a hair wider than the object: the box comes from the operator that drew
    // it, and the edge pixels can fall a fraction outside it, which would leave
    // a sliver of the deleted object behind. No wider than a hair, because the
    // save takes out whatever the box touches, and a whole point above a line
    // of single-spaced text reaches the line above it
    const pad = 0.25;
    const box = { x: sel.box.x - pad, y: sel.box.y - pad, w: sel.box.w + pad * 2, h: sel.box.h + pad * 2 };
    // A picture drawn over the object is not the object: the box takes out
    // everything inside it, so a picture that overlaps it would lose the part
    // inside - deleting a band would eat the top of the photo on top of it.
    // The pictures' own boxes are cut out of it first, and what is left is
    // taken out in pieces (one mark each, one undo step).
    let pieces = [box];
    const same = (a: { x: number; y: number; w: number; h: number }): boolean =>
      Math.abs(a.x - sel.box.x) < 0.01 && Math.abs(a.y - sel.box.y) < 0.01
      && Math.abs(a.w - sel.box.w) < 0.01 && Math.abs(a.h - sel.box.h) < 0.01;
    // A shape goes as one box, its own: the save drops the path whose box this
    // is and nothing else, so a picture drawn over part of it keeps its pixels
    // without the box having to be cut around it. Cut into pieces, the box
    // stopped being the shape's own and nothing matched it.
    const whole = sel.kind === 'shape' || sel.kind === 'shading';
    for (const o of whole ? [] : this.objectCache.get(sel.pageId) ?? []) {
      if (o.kind !== 'image' || o.unavailable) continue;
      // the picture being deleted is not a picture to keep out of the box:
      // cutting it out of its own box left no box at all, so a deleted
      // picture was never marked and stayed on the page and in the file
      if (same(o.box)) continue;
      pieces = pieces.flatMap((p) => subtractBox(p, o.box));
      if (!pieces.length) break;
    }
    for (const p of pieces) {
      doc.addAnnot(sel.pageId, {
        // the fill is never seen: a cover that removes an object is not drawn
        // (render.ts), the page is redrawn from the redaction instead
        id: newId('obj'), type: 'redact', x: p.x, y: p.y, w: p.w, h: p.h, color: '#ffffff', objectDelete: true,
        objectKind: sel.kind,
      });
    }
  }

  /**
   * Puts a new picture in the picked image's place: the old object is removed
   * on save (the box the mark carries) and the picture keeps the scanned box.
   */
  replaceObjectImage(assetId: string): boolean {
    const sel = this.objectSelection;
    const doc = this.doc;
    const asset = doc?.assets.get(assetId);
    const view = sel && this.viewer.views.get(sel.pageId);
    if (!sel || !doc || !asset || !view) return false;
    // the new picture takes the old one's box exactly; only the box that
    // removes the original is wider, so no edge of it is left behind
    const box = sel.box;
    const cover = coverBox(doc, sel.pageId, box);
    // the picture it replaces has to leave the file, or both would be drawn:
    // the cover is the box the save takes it out with, and the picture is
    // drawn over it, so the app and the saved page show the same thing
    const annot: ImageAnnot = {
      id: newId('img'), type: 'image', x: box.x, y: box.y, w: box.w, h: box.h,
      angle: doc.displayRotation(view.ref), asset: asset.id, cover,
    };
    doc.addAnnot(sel.pageId, annot);
    this.dropMovesFor(sel.pageId, box);
    doc.commit();
    this.forgetObjects(sel.pageId);
    this.setObjectSelection(null);
    this.setTool('select');
    this.select({ pageId: sel.pageId, id: annot.id });
    return true;
  }

  /** Edits the words of the picked text object through the usual Edit text flow. */
  editObjectText(): boolean {
    const sel = this.objectSelection;
    const view = sel && this.viewer.views.get(sel.pageId);
    if (!sel || !view || sel.kind !== 'text') return false;
    const [ux, uy] = [sel.box.x + sel.box.w / 2, sel.box.y + sel.box.h / 2];
    this.setObjectSelection(null);
    this.startEditTextAt(view, ux, uy);
    return true;
  }

  editSelectedText() {
    const a = this.selectedAnnot();
    const view = this.selection && this.viewer.views.get(this.selection.pageId);
    if (!a || !view || (a.type !== 'text' && a.type !== 'replace')) return;
    this.select(null);
    this.text.start(view, a);
  }

  // --- placing images and signatures ---------------------------------------------

  startPlacement(placement: Placement) {
    this.setTool(placement.then === 'sign' ? 'sign' : 'image');
    this.placement = placement;
    this.dispatchEvent(new CustomEvent('toolchange'));
  }

  cancelPlacement() {
    this.placement = null;
    this.ghost?.remove();
    this.ghost = null;
  }

  private placeAt(view: PageView, ux: number, uy: number) {
    const doc = this.doc!;
    const placement = this.placement!;
    const asset = doc.assets.get(placement.assetId);
    if (!asset) return;
    // the page is shown turned clockwise by its rotation, so turning the
    // picture counter-clockwise by the same amount makes it read upright
    const angle = doc.displayRotation(view.ref);
    const lw = placement.width;
    const lh = (lw * asset.height) / asset.width;
    const sideways = angle % 180 !== 0;
    const w = sideways ? lh : lw, h = sideways ? lw : lh;
    const annot: ImageAnnot = { id: newId('img'), type: 'image', x: ux - w / 2, y: uy - h / 2, w, h, angle, asset: asset.id };
    doc.addAnnot(view.ref.id, annot);
    doc.commit();
    this.cancelPlacement();
    this.setTool('select');
    this.select({ pageId: view.ref.id, id: annot.id });
  }

  private showGhost(view: PageView, clientX: number, clientY: number) {
    const doc = this.doc!;
    const asset = doc.assets.get(this.placement!.assetId);
    if (!asset) return;
    if (!this.ghost) {
      this.ghost = new Image();
      this.ghost.className = 'placement-ghost';
      this.ghost.src = asset.dataUrl;
    }
    if (this.ghost.parentElement !== view.overlay) view.overlay.append(this.ghost);
    const [x, y] = this.viewer.local(view, clientX, clientY);
    const wPx = this.placement!.width * this.viewer.scale;
    const hPx = (wPx * asset.height) / asset.width;
    Object.assign(this.ghost.style, { left: `${x - wPx / 2}px`, top: `${y - hPx / 2}px`, width: `${wPx}px`, height: `${hPx}px` });
  }

  // --- deleting, copying -----------------------------------------------------------

  /** Whether a copied mark is waiting to be pasted (the mark menu greys Paste out when not). */
  get canPaste() {
    return !!this.clipboard;
  }

  deleteSelected() {
    const doc = this.doc;
    if (!doc || !this.selected.length) return false;
    // every selected mark goes in one undo step
    for (const sel of this.selected) doc.removeAnnot(sel.pageId, sel.id);
    doc.commit();
    this.select(null);
    return true;
  }

  copySelected(cut = false) {
    const a = this.selectedAnnot();
    // another app's mark is drawn by the file, so there's nothing here to copy
    if (!a || a.type === 'other') return false;
    this.clipboard = { annot: structuredClone(a), pasteCount: 0 };
    if (cut) this.deleteSelected();
    return true;
  }

  paste() {
    const doc = this.doc;
    if (!doc || !this.clipboard) return false;
    const pageId = this.viewer.currentPageId ?? doc.pages[0]?.id;
    if (!pageId) return false;
    this.clipboard.pasteCount++;
    const offset = 12 * this.clipboard.pasteCount;
    const copy = { ...moveAnnot(structuredClone(this.clipboard.annot), offset, -offset), id: newId('a') } as Annot;
    // a pasted picture is just a picture: it doesn't stand for the one the
    // original replaced, and nothing here needs taking out of the file
    if (copy.type === 'image') delete copy.cover;
    // a pasted replacement no longer sits on the text it replaced, so it
    // becomes ordinary text
    const annot: Annot = copy.type === 'replace'
      ? { id: copy.id, type: 'text', x: copy.x, y: copy.y, angle: copy.angle, text: copy.text, size: copy.size, font: copy.font, family: copy.family, bold: copy.bold, italic: copy.italic, underline: copy.underline, color: copy.color, background: copy.background, align: copy.align, opacity: copy.opacity }
      : copy;
    doc.addAnnot(pageId, annot);
    doc.commit();
    if (this.tool !== 'select') this.setTool('select');
    this.select({ pageId, id: annot.id });
    return true;
  }

  duplicateSelected() {
    const doc = this.doc;
    if (!doc) return false;
    const originals = this.selectedAnnots().filter((a) => a.type !== 'other');
    if (!originals.length) return false;
    const copies: Selection[] = [];
    for (const a of originals) {
      const where = this.selected.find((s) => s.id === a.id)!;
      const copy = { ...moveAnnot(structuredClone(a), 12, -12), id: newId('a') } as Annot;
      // a copy of a picture that replaced one is just a picture
      if (copy.type === 'image') delete copy.cover;
      doc.addAnnot(where.pageId, copy);
      copies.push({ pageId: where.pageId, id: copy.id });
    }
    doc.commit();
    this.selectMany(copies);
    return true;
  }

  /**
   * Swaps the picture in the selected image mark for another one, leaving the
   * box exactly where it was, so a replaced picture keeps its place on the page.
   */
  async replaceSelectedImage(dataUrl: string): Promise<boolean> {
    const doc = this.doc;
    const at = this.selection;
    if (!doc || !at) return false;
    const annot = doc.annots(at.pageId).find((a) => a.id === at.id);
    if (!annot || annot.type !== 'image') return false;
    const asset = await doc.addAsset(dataUrl);
    // a turned picture no longer says its own shape through the box, so keep the ratio
    const ratio = annot.angle % 90 !== 0 ? asset.width / asset.height : undefined;
    if (annot.native) {
      // a picture the page itself drew: the file would go on drawing it, so it
      // leaves the file the way the Edit object tool's replace sends it, and
      // the mark stops standing for it (a box the save takes it out with)
      const was = annot.native;
      const { native: _gone, ...rest } = annot;
      const replaced: ImageAnnot = {
        ...rest, asset: asset.id, ratio,
        cover: coverBox(doc, at.pageId, was),
      };
      doc.updateAnnot(at.pageId, replaced);
      // the page draws its own picture where the file has it again, and the
      // cover is what hides it now
      this.viewer.setHidden(at.pageId, null);
      this.cutOuts.delete(annot.asset);
      doc.images.delete(annot.asset);
    } else {
      doc.updateAnnot(at.pageId, { ...annot, asset: asset.id, ratio });
    }
    doc.commit();
    this.select(at);
    return true;
  }

  nudge(dxPx: number, dyPx: number) {
    const doc = this.doc;
    const at = this.selection;
    const view = at && this.viewer.views.get(at.pageId);
    if (!doc || !at || !view?.viewport) return;
    // convert a screen-direction nudge into user space, honouring rotation
    const [x0, y0] = view.viewport.convertToPdfPoint(0, 0);
    const [x1, y1] = view.viewport.convertToPdfPoint(dxPx * this.viewer.scale, dyPx * this.viewer.scale);
    // every selected mark steps together; the key's release commits one step
    for (const sel of this.selected) {
      const a = doc.annots(sel.pageId).find((x) => x.id === sel.id);
      if (!a || a.type === 'other') continue;
      doc.updateAnnot(sel.pageId, moveAnnot(a, x1 - x0, y1 - y0));
    }
  }

  // --- pointer handling -----------------------------------------------------------

  private attach() {
    const root = this.viewer.container;
    root.addEventListener('pointerdown', (e) => {
      if (this.touchDown(e)) return;
      this.onPointerDown(e);
    });
    // a pinch takes over from whatever the first finger started
    root.addEventListener('pointermove', (e) => this.touchMove(e));
    const lift = (e: PointerEvent) => this.touchUp(e);
    root.addEventListener('pointerup', lift);
    root.addEventListener('pointercancel', lift);
    // Clicking the page shouldn't move keyboard focus (or start a text
    // selection); otherwise a text box we just opened would lose focus at once.
    // A Select press on the PDF's own words is followed in text-select.ts,
    // which sets the selection itself, so all this does is keep it.
    root.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest(TYPED_INTO)) return;
      // The press doesn't take focus (see below), so a box the app owns — the
      // page number, the find box — would keep it, and the next Ctrl+Z would
      // go to that box instead of to the document. A press on the page means
      // the page has the keyboard now; a box being typed into keeps it.
      const focused = document.activeElement as HTMLElement | null;
      if (focused && focused !== document.body && !focused.closest(TYPED_INTO)) focused.blur();
      e.preventDefault();
      if (!this.selectingText) clearPageText();
      this.selectingText = false;
    });
    this.viewer.setTextSelectable(this.tool === 'select' || this.tool === 'highlight');
    root.addEventListener('pointermove', (e) => {
      this.lastPointerAt = performance.now();
      this.onPointerMove(e);
    });
    root.addEventListener('pointerup', (e) => {
      this.lastPointerAt = performance.now();
      this.onPointerUp(e);
    });
    root.addEventListener('pointercancel', () => this.cancelDrag());
    // A drag that has started also follows the plain mouse events. On every
    // machine we have, the pointer events arrive and these are ignored; but a
    // press that is not followed by a single pointermove (which is what a drag
    // that does nothing looks like) still moves the picture, because the mouse
    // events keep coming. The coordinates are compared so a machine that sends
    // both never applies one movement twice.
    const asPointer = (e: MouseEvent) => e as unknown as PointerEvent;
    root.addEventListener('mousemove', (e) => {
      if (!this.drag || performance.now() - this.lastPointerAt < 50) return;
      if (this.lastMouse && this.lastMouse[0] === e.clientX && this.lastMouse[1] === e.clientY) return;
      this.lastMouse = [e.clientX, e.clientY];
      this.onPointerMove(asPointer(e));
    });
    root.addEventListener('mouseup', (e) => {
      if (!this.drag || performance.now() - this.lastPointerAt < 50) return;
      this.lastMouse = null;
      this.onPointerUp(asPointer(e));
    });
    root.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    // a held finger selects words our way (text-select.ts); the phone's own
    // long-press menu and selection handles would fight it. On a computer a
    // right-click on a mark picks it and asks app.ts for its menu; the page
    // and the page list have no menu of their own yet.
    root.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('.page-text')) e.preventDefault();
      if (isMobile()) return;
      const view = this.viewer.viewAt(e.target);
      if (!view?.viewport || !this.doc) return;
      const [ux, uy] = this.viewer.toUser(view, e.clientX, e.clientY);
      const hit = this.topmostAt(view, ux, uy);
      if (!hit) return;
      e.preventDefault();
      this.select({ pageId: view.ref.id, id: hit.id });
      this.dispatchEvent(new CustomEvent('mark-menu', {
        detail: { pageId: view.ref.id, id: hit.id, clientX: e.clientX, clientY: e.clientY },
      }));
    });
    root.addEventListener('pointerleave', () => {
      this.clearHover();
      this.ghost?.remove();
    });
    root.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // trackpad pinches arrive as small ctrl+wheel deltas
      const factor = Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 10 ? 0.01 : 0.002));
      this.viewer.setScale(this.viewer.scale * factor, e);
    }, { passive: false });

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
  }

  // --- touch: two fingers zoom and scroll, whatever tool is picked ---------------------------------

  private touches = new Map<number, { x: number; y: number }>();
  /** Set by a Select press that started selecting the page's words, so mousedown keeps it. */
  private selectingText = false;
  private pinch: { distance: number; scale: number; mid: { x: number; y: number }; frame: number } | null = null;

  private fingers() {
    const [a, b] = [...this.touches.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  /** Returns true when the touch belongs to a pinch, so the tools should leave it alone. */
  private touchDown(e: PointerEvent): boolean {
    if (e.pointerType !== 'touch') return false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size < 2) return this.pinch !== null;
    if (!this.pinch) {
      // undo whatever the first finger began (a stroke, a move) and switch to zooming
      this.cancelDrag();
      const { distance, mid } = this.fingers();
      this.pinch = { distance, scale: this.viewer.scale, mid, frame: 0 };
    }
    return true;
  }

  private touchMove(e: PointerEvent) {
    if (e.pointerType !== 'touch' || !this.touches.has(e.pointerId)) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pinch = this.pinch;
    if (!pinch || this.touches.size < 2) return;
    e.stopImmediatePropagation();
    if (pinch.frame) return;
    pinch.frame = requestAnimationFrame(() => {
      pinch.frame = 0;
      if (this.pinch !== pinch || this.touches.size < 2) return;
      const { distance, mid } = this.fingers();
      this.viewer.setScale(pinch.scale * (distance / pinch.distance), { clientX: mid.x, clientY: mid.y });
      const c = this.viewer.container;
      c.scrollLeft -= mid.x - pinch.mid.x;
      c.scrollTop -= mid.y - pinch.mid.y;
      pinch.mid = mid;
    });
  }

  private touchUp(e: PointerEvent) {
    if (e.pointerType !== 'touch') return;
    this.touches.delete(e.pointerId);
    // the pinch ends once every finger is off the screen
    if (!this.touches.size && this.pinch) {
      cancelAnimationFrame(this.pinch.frame);
      this.pinch = null;
    }
  }

  private tolerance() {
    return 5 / this.viewer.scale;
  }

  /**
   * The mark a press belongs to: the one whose own outline caught the point, or
   * failing that the one whose box covers it. A line, a stroke of handwriting
   * and a shape's inside are all thin or hollow to hit, and a press a few
   * points off one of them would otherwise fall through to whatever the page
   * itself draws underneath. What the eye sees under the pointer is what moves,
   * and nothing is lifted out of the page through it.
   */
  private coveringMark(view: PageView, ux: number, uy: number): Annot | null {
    const annots = this.doc!.annots(view.ref.id);
    const tol = this.tolerance();
    for (let i = annots.length - 1; i >= 0; i--) {
      const a = annots[i];
      if (hitTest(a, ux, uy, tol)) return a;
    }
    for (let i = annots.length - 1; i >= 0; i--) {
      const a = annots[i];
      const b = annotBounds(a);
      if (ux >= b.x - tol && ux <= b.x + b.w + tol && uy >= b.y - tol && uy <= b.y + b.h + tol) return a;
    }
    return null;
  }

  private topmostAt(view: PageView, ux: number, uy: number, filter?: (a: Annot) => boolean): Annot | null {
    const annots = this.doc!.annots(view.ref.id);
    for (let i = annots.length - 1; i >= 0; i--) {
      const a = annots[i];
      // a mark that takes an object out is scaffolding for the save, not
      // something he put on the page: pressing the place a deleted object came
      // from with Edit object drew a dashed box round empty page, which reads
      // as the delete having failed
      if (this.tool === 'object' && a.type === 'redact' && a.objectDelete) continue;
      if (filter && !filter(a)) continue;
      if (hitTest(a, ux, uy, this.tolerance())) return a;
    }
    return null;
  }

  private handleAt(view: PageView, clientX: number, clientY: number): number {
    const a = this.selectedAnnot();
    if (!a || this.selection!.pageId !== view.ref.id) return -1;
    // A picture the page itself drew is the Edit object tool's alone: four
    // corners and a turning knob. A picture placed in the document is resized
    // with either tool, and Select draws it eight handles and no turning knob,
    // because resizing is what Select does with a picture he placed. A text
    // box's ends belong to the text tools that made it.
    const placed = a.type === 'image' && !a.native;
    if (a.type === 'image' && this.tool !== 'object' && !(this.tool === 'select' && placed)) return -1;
    const [px, py] = this.viewer.local(view, clientX, clientY);
    const handles = placed && this.tool === 'select' ? pictureFrame(a as ImageAnnot) : handlesFor(a);
    // A text box is resized from its four corners and from nowhere else: the
    // middle of the box is for selecting it and for the caret, never for a
    // resize, so a press that is not on a corner is not a press on a handle.
    for (let i = 0; i < handles.length; i++) {
      const [hx, hy] = this.viewer.toLocal(view, ...handles[i]);
      if (Math.abs(hx - px) <= HANDLE_HIT / 2 && Math.abs(hy - py) <= HANDLE_HIT / 2) return i;
    }
    return -1;
  }

  /** The selected picture's turning handle, if the pointer is on it. */
  private turnHandleAt(view: PageView, clientX: number, clientY: number): { original: ImageAnnot; centre: Point } | null {
    const a = this.selectedAnnot();
    if (this.tool !== 'object') return null;
    if (a?.type !== 'image' || this.selection!.pageId !== view.ref.id) return null;
    const b = annotBounds(a);
    const corners = ([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]] as Point[])
      .map(([x, y]) => this.viewer.toLocal(view, x, y) as Point);
    const { centre, knob, radius } = turnHandle(corners, 1, view.el.getBoundingClientRect().height);
    const [px, py] = this.viewer.local(view, clientX, clientY);
    return Math.hypot(px - knob[0], py - knob[1]) <= radius + 3 ? { original: a, centre } : null;
  }

  private onPointerDown(e: PointerEvent) {
    const doc = this.doc;
    if (!doc || (e.button === 0 && this.spaceDown)) {
      if (doc) this.startPan(e);
      return;
    }
    // the eraser end of a pen rubs out, whatever the tool
    const penEraser = e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0);
    if (e.button !== 0 && !penEraser) return;
    if ((e.target as HTMLElement).closest(TYPED_INTO)) return;

    const view = this.viewer.viewAt(e.target);
    const wasEditing = this.text.active;
    if (wasEditing) {
      this.text.finish();
      this.layoutGrips();
    }

    if (!view?.viewport) {
      this.select(null);
      if (this.tool === 'hand' || e.pointerType === 'touch') this.startPan(e);
      return;
    }

    const [ux, uy] = this.viewer.toUser(view, e.clientX, e.clientY);
    const pageId = view.ref.id;
    const capture = () => this.viewer.container.setPointerCapture(e.pointerId);
    // A box drawn on the page: the press started on nothing the tool can pick,
    // so it draws a selection box and what it catches is chosen on release.
    const startMarquee = (v: PageView) => {
      const el = document.createElement('div');
      el.className = 'marquee';
      v.overlay.append(el);
      this.drag = { kind: 'marquee', view: v, start: [ux, uy], el, moved: false };
      capture();
    };

    const tool: Tool = penEraser ? 'eraser' : this.tool;
    switch (tool) {
      case 'hand':
        // the Hand tool is how a link is followed here, the way it is in a
        // reader: dragging still moves the page, a click on a link opens it
        if (this.openLinkAt(view, ux, uy)) return;
        this.startPan(e);
        return;

      case 'select': {
        this.pick = null;
        // Ctrl (or Cmd) turns a click into "go there", whatever is selected
        if ((e.ctrlKey || e.metaKey) && this.openLinkAt(view, ux, uy)) {
          e.preventDefault();
          return;
        }
        // Select picks a mark up and moves it; a picture he placed shows its
        // eight handles here too, so it can be resized with the tool already in
        // hand (see handleAt). A picture the page itself drew, and its turning
        // knob, stay the Edit object tool's (the 'object' case below). A text
        // box keeps the ends that make it wider or narrower, because that
        // belongs to its text.
        const handle = this.handleAt(view, e.clientX, e.clientY);
        if (handle >= 0) {
          const original = this.selectedAnnot()!;
          this.drag = { kind: 'handle', view, original, index: handle };
          this.holdPicture(view, original);
          this.viewer.beginLive(pageId, this.selection!.id);
          capture();
          return;
        }
        const hit = this.topmostAt(view, ux, uy);
        if (hit) {
          // another app's mark can be picked too, to delete it
          const picked = { pageId, id: hit.id };
          if (e.shiftKey) {
            // shift-click adds it to the selection, or takes it out again
            this.toggleSelected(picked);
            return;
          }
          // pressing one of several keeps them all, so the drag can move the group
          if (this.isSelected(pageId, hit.id)) this.makePrimary(picked);
          else this.select(picked);
          // The press carries on into a drag of the mark, the way the press that
          // drew it did: one mark moves on its own, several move together. A
          // picture the PDF itself drew is still the Edit object tool's to move,
          // so a group holding one moves the marks around it and leaves it be.
          const original = doc.annots(pageId).find((a) => a.id === hit.id);
          // a redaction cannot be dragged off what it removes (see the 'object'
          // case): the content under it is still there until the save takes it out
          const draggable = !!original && original.type !== 'other' && original.type !== 'redact'
            && !(original.type === 'image' && original.native);
          if (this.selected.length > 1) {
            this.drag = {
              kind: 'move-many', view, start: [ux, uy], moved: false, pressed: picked,
              // a redaction in the group stays put: see the 'object' case
              originals: draggable ? this.selectedAnnots().filter((a) => a.type !== 'redact') : [],
            };
            capture();
          } else if (draggable) {
            this.drag = { kind: 'move', view, original: original!, start: [ux, uy], moved: false };
            capture();
          }
        } else {
          this.select(null);
          // a picture the PDF drew: picking it up makes it a mark the save can move,
          // and the press carries on into a drag of it (see pickPageImage)
          this.pick = { pointerId: e.pointerId, ux, uy };
          // a press that lifts a picture the page drew is a picture drag: it
          // must not also start a marquee, or the drag draws a selection box
          // over the page and the lift selects everything the box touched
          const liftedPicture = this.pickPageImage(view, ux, uy, e.pointerId);
          // on a touch screen, dragging an empty spot scrolls the page
          // (holding a finger still on a word selects it instead)
          if (e.pointerType === 'touch') {
            clearPageText();
            this.startPan(e);
            holdToSelect(e, () => {
              this.drag = null;
              this.viewer.container.classList.remove('panning');
            });
          }
          // on or beside the page's own words, select them to copy; anywhere
          // else, drag a marquee round the marks it touches
          else if (!liftedPicture && startTextSelect(e)) this.selectingText = true;
          // anywhere else, a box: it catches his own marks that it touches,
          // and an empty box catches nothing rather than the page
          else if (!liftedPicture) { this.select(null); startMarquee(view); }
        }
        return;
      }

      case 'eraser': {
        this.drag = { kind: 'erase', view, erased: 0 };
        this.eraseAt(view, ux, uy);
        capture();
        return;
      }

      case 'pen': {
        if (e.pointerType === 'pen') this.penSeen = true;
        // once a pen is in use, a hand resting on the screen moves the page instead of drawing
        if (e.pointerType === 'touch' && this.penSeen) {
          this.startPan(e);
          return;
        }
        const s = this.styles.pen;
        const points: Point[] = [[ux, uy]];
        // a pen says how hard it's pressed; a mouse or finger doesn't
        const pressure = e.pointerType === 'pen' ? [e.pressure || 0.5] : null;
        // a stroke started soon after the last one, close to it, joins it as one mark
        const base = this.joinableInk(view, ux, uy);
        let id: string;
        if (base) {
          id = base.id;
        } else {
          id = newId('ink');
          doc.addAnnot(pageId, { id, type: 'ink', points, ...(pressure ? { pressure } : {}), color: s.color, width: s.width, opacity: s.opacity });
        }
        this.drag = { kind: 'ink', view, id, points, pressure, base };
        this.viewer.beginLive(pageId, id);
        if (base) this.showStroke(this.drag, { points, ...(pressure ? { pressure } : {}) }, true);
        capture();
        e.preventDefault();
        return;
      }

      case 'line':
      case 'arrow': {
        const s = this.styles.line;
        const id = newId('ln');
        doc.addAnnot(pageId, { id, type: tool, x1: ux, y1: uy, x2: ux, y2: uy, color: s.color, width: s.width });
        this.drag = { kind: 'line', view, id, start: [ux, uy] };
        this.viewer.beginLive(pageId, id);
        capture();
        return;
      }

      case 'callout': {
        // press on an existing callout to type in it again
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'callout');
        if (existing) {
          this.pressText(view, existing, ux, uy, capture);
          return;
        }
        if (wasEditing) return; // that click just closed the editor
        this.newCalloutAt(view, e.clientX, e.clientY);
        e.preventDefault();
        return;
      }

      case 'text': {
        // the selected box's ends make it wider or narrower
        const handle = this.handleAt(view, e.clientX, e.clientY);
        if (handle >= 0) {
          this.drag = { kind: 'handle', view, original: this.selectedAnnot()!, index: handle };
          this.viewer.beginLive(pageId, this.selection!.id);
          capture();
          return;
        }
        // press on a text box: drag moves it, a plain click types in it
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace' || a.type === 'callout');
        if (existing) {
          this.pressText(view, existing, ux, uy, capture);
          return;
        }
        if (wasEditing) return; // that click just closed the editor
        if (this.selection) {
          this.select(null);
          return; // first click away from a selected box just lets go of it
        }
        this.newTextAt(view, e.clientX, e.clientY);
        e.preventDefault();
        return;
      }

      case 'typewriter': {
        // press on words already typed to go on typing in them, like the Text tool
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace' || a.type === 'callout');
        if (existing) {
          this.pressText(view, existing, ux, uy, capture);
          return;
        }
        if (wasEditing) return; // that click just closed the editor
        if (this.selection) {
          this.select(null);
          return; // first click away from a selected box just lets go of it
        }
        this.newTextAt(view, e.clientX, e.clientY, 'typewriter');
        e.preventDefault();
        return;
      }

      case 'textbox': {
        // a press on a box that is already there edits it; anywhere else drags
        // out a new one
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace' || a.type === 'callout');
        if (existing) {
          this.pressText(view, existing, ux, uy, capture);
          return;
        }
        if (wasEditing) return;
        if (this.selection) {
          this.select(null);
          return;
        }
        const el = document.createElement('div');
        el.className = 'textbox-rect';
        view.overlay.append(el);
        this.drag = { kind: 'textbox', view, start: [ux, uy], el };
        capture();
        e.preventDefault();
        return;
      }

      case 'edit-text': {
        if (wasEditing) return;
        e.preventDefault();
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace' || a.type === 'callout');
        if (existing) {
          this.pressText(view, existing, ux, uy, capture);
          return;
        }
        this.select(null);
        this.startEditTextAt(view, ux, uy);
        return;
      }

      case 'object': {
        e.preventDefault();
        this.pick = null;
        // what the panel describes, whatever the press does next: the object
        // under the pointer, picked by the tool's own scan
        this.pickObject(view, ux, uy);
        // the turning handle, then the resize handles, then the picture itself
        const turn = this.turnHandleAt(view, e.clientX, e.clientY);
        if (turn) {
          const [px, py] = this.viewer.local(view, e.clientX, e.clientY);
          this.drag = { kind: 'turn', view, original: turn.original, centre: turn.centre, start: Math.atan2(py - turn.centre[1], px - turn.centre[0]) };
          Object.assign(turnGuide, { active: true, pointer: [px, py], snapped: false });
          this.viewer.beginLive(pageId, this.selection!.id);
          capture();
          return;
        }
        const handle = this.handleAt(view, e.clientX, e.clientY);
        if (handle >= 0) {
          const original = this.selectedAnnot()!;
          this.drag = { kind: 'handle', view, original, index: handle };
          this.holdPicture(view, original);
          this.viewer.beginLive(pageId, this.selection!.id);
          capture();
          return;
        }
        // a mark of his own, lifted out of the page or drawn on it, moves like
        // any other mark; the page's own pictures are only reached when there
        // is no mark over the point at all
        const hit = this.coveringMark(view, ux, uy);
        // a mark that takes an object out is scaffolding for the save, not a
        // mark he made: pressing where a deleted object was selected it and
        // drew a dashed box round empty page, which reads as the delete having
        // failed
        const scaffolding = !!hit && hit.type === 'redact' && 'objectDelete' in hit && !!(hit as { objectDelete?: true }).objectDelete;
        if (hit && hit.type !== 'other' && !scaffolding) {
          this.select({ pageId, id: hit.id });
          // a redaction is a box that says what is under it is gone: the save
          // takes the content out, so dragging the box off it would show the
          // content again and make the delete a lie. It stays where it was put.
          if (hit.type === 'redact') return;
          this.drag = { kind: 'move', view, original: hit, start: [ux, uy], moved: false, hidden: nativeCover(hit) };
          capture();
          return;
        }
        // nothing of the page's own under the pointer: draw a box and select
        // what it catches when it comes up. A cold page draws the box too, and
        // the scan that lands a moment later takes it back if it turns out
        // something was under the press after all (see pickObject) - waiting
        // for the scan first made the very first drag after choosing the tool
        // do nothing at all.
        const cached = this.objectCache.get(pageId);
        const known = cached ? this.withoutDeleted(pageId, cached) : null;
        if (!known || !objectAt(known, ux, uy, this.objectFilter, this.tolerance())) {
          this.setObjectSelections([]);
          // the press can still turn out to be on something the scan has not
          // reported yet: the lift keeps its chance, and it takes the box back
          // the moment it lifts anything (see liftUnderPointer)
          this.pick = { pointerId: e.pointerId, ux, uy };
          this.liftOnMove = { view, pointerId: e.pointerId };
          startMarquee(view);
          return;
        }
        // what the tool is for: pick the page's own picture. The lift into a
        // mark waits for the first move, so a click that only picks something
        // leaves no undo step behind.
        this.pick = { pointerId: e.pointerId, ux, uy };
        this.liftOnMove = { view, pointerId: e.pointerId };
        return;
      }

      case 'image':
      case 'sign':
        if (this.placement) this.placeAt(view, ux, uy);
        return;

      case 'note': {
        // a click on an existing note opens it rather than stacking another
        const existing = this.topmostAt(view, ux, uy, (a) => a.type === 'note');
        if (existing) {
          this.select({ pageId, id: existing.id });
          this.drag = { kind: 'move', view, original: existing, start: [ux, uy], moved: false };
          capture();
          return;
        }
        const s = this.styles.note;
        const note: NoteAnnot = {
          id: newId('note'), type: 'note', x: ux - 4, y: uy - 16, w: 20, h: 20,
          text: '', color: s.color, opacity: s.opacity, author: commentAuthor(), created: Date.now(),
        };
        doc.addAnnot(pageId, note);
        doc.commit();
        this.select({ pageId, id: note.id });
        this.dispatchEvent(new CustomEvent('note-created', { detail: note.id }));
        e.preventDefault();
        return;
      }

      case 'stamp': {
        const stamp = this.newStamp(view, ux, uy);
        doc.addAnnot(pageId, stamp);
        doc.commit();
        this.setTool('select');
        this.select({ pageId, id: stamp.id });
        return;
      }

      case 'link': {
        // a box, drawn the way a crop box is, and the dialog comes when it is
        // finished: nothing is added to the document until it says where to
        const el = document.createElement('div');
        el.className = 'link-rect';
        view.overlay.append(el);
        this.drag = { kind: 'linkbox', view, start: [ux, uy], el };
        capture();
        e.preventDefault();
        return;
      }

      case 'crop': {
        const el = document.createElement('div');
        el.className = 'crop-rect';
        view.overlay.append(el);
        this.drag = { kind: 'crop', view, start: [ux, uy], el };
        capture();
        e.preventDefault();
        return;
      }

      case 'polygon': {
        const poly = this.polygon;
        if (poly) {
          const [fx, fy] = poly.points[0];
          const backToStart = poly.points.length >= 3 && Math.hypot(ux - fx, uy - fy) <= this.tolerance() * 1.5;
          if (backToStart) {
            this.finishPolygon(true);
            return;
          }
          const points = [...poly.points, [ux, uy] as Point];
          this.polygon = { ...poly, points };
          const mark = doc.annots(poly.pageId).find((a) => a.id === poly.id);
          if (mark && mark.type === 'poly') doc.updateAnnot(poly.pageId, { ...mark, points });
          return;
        }
        const style = this.styles.line;
        const id = newId('poly');
        doc.addAnnot(pageId, { id, type: 'poly', points: [[ux, uy]] as Point[], closed: false, color: style.color, width: style.width });
        this.viewer.beginLive(pageId, id);
        this.polygon = { pageId, id, points: [[ux, uy]] };
        return;
      }

      default:
        // the Highlight tool pressed on the PDF's words follows them, line by
        // line, like selecting them; pressed anywhere else it draws a box
        if (this.tool === 'highlight' && e.pointerType !== 'touch' && startTextSelect(e)) {
          this.selectingText = true;
          return;
        }
        if (BOX_TOOLS.has(this.tool)) {
          const id = newId('box');
          doc.addAnnot(pageId, this.newBox(id, ux, uy));
          this.drag = { kind: 'box', view, id, start: [ux, uy] };
          this.viewer.beginLive(pageId, id);
          capture();
        }
    }
  }

  /**
   * Opens the line of the PDF's own text nearest a point, as a replacement, and
   * starts typing in it. Shared by the Edit text tool, the Edit object tool and
   * a double-click on the page's own words with Select.
   */
  private startEditTextAt(view: PageView, ux: number, uy: number) {
    const doc = this.doc;
    if (!doc) return;
    const pageId = view.ref.id;
    void textRuns(view).then(async (runs) => {
      const run = runAt(runs, ux, uy, this.tolerance());
      if (!run) {
        // Nothing to type over at that spot. A page with no text at all (a scan)
        // used to look like a dead tool: app.ts answers this event with the
        // offer of the OCR the app already has (see 'textedit-none').
        if (!runs.length) this.dispatchEvent(new CustomEvent('textedit-none', { detail: { pageId } }));
        return;
      }
      if (!EDIT_TEXT_TOOLS.has(this.tool)) return;
      this.clearHover();
      // A paragraph whose lines wrapped is edited as a whole, so an edit to one
      // line re-wraps the block and the lines below move with it. Anything else
      // — a column of short entries, a table's cells — is edited as the single
      // line it is, and the panel says the words will not re-flow.
      const lines = paragraphOf(runs, run);
      const prose = looksWrapped(lines);
      const mixed = prose && blockHasOtherStyles(lines, runs, run);
      // a block whose last line runs to its right edge has words somewhere else
      const runsOff = !mixed && blockLinesRunOff(lines);
      const wrapped = prose && !mixed && !runsOff;
      const annot = wrapped ? await paragraphReplacement(this.viewer, view, lines, run) : await replacementFor(this.viewer, view, run);
      if (lines.length > 1 && !wrapped) {
        const reason = mixed ? 'mixed' : runsOff ? 'runsOff' : 'column';
        this.dispatchEvent(new CustomEvent('textedit-noreflow', { detail: { pageId, reason } }));
      }
      // Keep the line's own font when it's embedded and safe to reuse.
      // Usually it's already loaded from hovering; don't keep the click
      // waiting long if it isn't.
      const lookup = originalFamily(doc, view, run);
      const found = await within(lookup, 700, null);
      if (!EDIT_TEXT_TOOLS.has(this.tool) || this.text.active) return;
      if (found?.family) annot.family = found.family.key;
      else if (lostFont(found?.reason)) annot.unkeptFont = run.fontName;
      doc.addAnnot(pageId, annot);
      // the caret goes where he clicked, not the whole line selected
      this.text.start(view, annot, { isNew: true, caretAt: { x: ux, y: uy } });
      if (!found?.family) {
        // arrived late: switch over if the user is still in that box
        void lookup.then((late) => {
          if (late.family) {
            if (this.text.isEditing(annot.id)) this.text.restyle({ family: late.family.key });
            return;
          }
          // the font is there and can't be reused: say so on the mark, so the
          // save names the font it leaves behind
          if (!lostFont(late.reason)) return;
          const live = doc.annots(pageId).find((a) => a.id === annot.id);
          if (live && live.type === 'replace') doc.updateAnnot(pageId, { ...live, unkeptFont: run.fontName });
        });
      }
    });
  }

  /** Starts a press on a text box: dragging moves it, a click edits it. */
  private pressText(view: PageView, annot: Annot, ux: number, uy: number, capture: () => void) {
    this.select({ pageId: view.ref.id, id: annot.id });
    this.drag = { kind: 'move', view, original: annot, start: [ux, uy], moved: false, editOnClick: true };
    capture();
  }

  private newBox(id: string, x: number, y: number): Annot {
    const base = { id, x, y, w: 0, h: 0 };
    switch (this.tool) {
      case 'highlight':
        // the tool's own strength goes with the box: a highlight dragged over
        // a picture or empty space is as see-through as one over words
        return { ...base, type: 'highlight', color: this.styles.highlight.color, opacity: this.styles.highlight.opacity };
      case 'whiteout':
        return { ...base, type: 'whiteout', color: this.styles.whiteout.color };
      case 'shade':
        return { ...base, type: 'whiteout', color: this.styles.shade.color, opacity: this.styles.shade.opacity };
      case 'redact':
        return { ...base, type: 'redact', color: this.styles.redact.color };
      case 'ellipse':
        return { ...base, type: 'ellipse', ...this.styles.shape };
      case 'cloud':
        return { ...base, type: 'cloud', color: this.styles.shape.color, width: this.styles.shape.width };
      case 'field': {
        const kind = this.styles.field.kind;
        const field: FieldAnnot = { ...base, type: 'field', kind, name: this.fieldName(kind), options: kind === 'dropdown' ? ['Option 1', 'Option 2'] : [], required: false, angle: 0 };
        return field;
      }
      default:
        return { ...base, type: 'rect', ...this.styles.shape };
    }
  }

  /**
   * Ends the polygon being drawn: closed joins the last corner to the first.
   * Fewer than two corners is not a shape, so the mark is taken away again.
   */
  private finishPolygon(closed: boolean) {
    const poly = this.polygon;
    const doc = this.doc;
    this.polygon = null;
    if (!poly || !doc) return;
    const mark = doc.annots(poly.pageId).find((a) => a.id === poly.id);
    if (!mark || mark.type !== 'poly' || poly.points.length < 2) {
      if (mark) doc.removeAnnot(poly.pageId, poly.id);
      this.viewer.endLive();
      doc.commit();
      this.setTool('select');
      return;
    }
    doc.updateAnnot(poly.pageId, { ...mark, closed });
    this.viewer.endLive();
    doc.commit();
    this.setTool('select');
    this.select({ pageId: poly.pageId, id: poly.id });
  }

  /** A name no other field in the document has yet: "Text 1", "Text 2"... */
  private fieldName(kind: FieldKind): string {
    const doc = this.doc!;
    const used = new Set(doc.pages.flatMap((p) => doc.annots(p.id)).filter((a) => a.type === 'field').map((a) => (a as FieldAnnot).name));
    let n = 1;
    while (used.has(`${FIELD_NAMES[kind]} ${n}`)) n++;
    return `${FIELD_NAMES[kind]} ${n}`;
  }

  /** A stamp centred on (ux, uy), sized to fit its words and turned upright. */
  private newStamp(view: PageView, ux: number, uy: number): StampAnnot {
    const s = this.styles.stamp;
    const h = 40;
    const date = s.date ? stampDate() : null;
    const labelSize = date ? h * 0.42 : h * 0.56;
    const words = lineWidth({ font: 'sans', bold: true, italic: false }, s.label, labelSize);
    const w = Math.max(h * 2.2, words / 0.86 + h * 0.5);
    const angle = this.doc!.displayRotation(view.ref);
    const sideways = angle % 180 !== 0;
    const bw = sideways ? h : w, bh = sideways ? w : h;
    return { id: newId('stamp'), type: 'stamp', x: ux - bw / 2, y: uy - bh / 2, w: bw, h: bh, label: s.label, color: s.color, date, angle };
  }

  private startPan(e: PointerEvent) {
    const c = this.viewer.container;
    this.drag = { kind: 'pan', x: e.clientX, y: e.clientY, left: c.scrollLeft, top: c.scrollTop };
    c.setPointerCapture(e.pointerId);
    c.classList.add('panning');
    e.preventDefault();
  }

  /**
   * The Eraser: takes away the stroke of handwriting it touches (not the
   * whole word it's part of), or any other mark it touches. Set to rub out
   * only part, it takes away just the bits of handwriting it passes over.
   */
  private eraseAt(view: PageView, ux: number, uy: number) {
    const doc = this.doc;
    if (!doc || this.drag?.kind !== 'erase') return;
    const pageId = view.ref.id;
    const { mode, size } = this.styles.eraser;
    if (mode === 'part') {
      for (const a of doc.annots(pageId)) {
        if (a.type !== 'ink') continue;
        const rest = rubOut(a, ux, uy, size / 2);
        if (rest === a) continue;
        if (rest) doc.updateAnnot(pageId, rest);
        else doc.removeAnnot(pageId, a.id);
        this.drag.erased++;
      }
      return;
    }
    const hit = this.topmostAt(view, ux, uy);
    if (!hit) return;
    if (hit.type === 'ink') {
      const k = strokeAt(hit, ux, uy, this.tolerance());
      const rest = withStrokes(hit, inkStrokes(hit).filter((_, i) => i !== k));
      if (rest) doc.updateAnnot(pageId, rest);
      else doc.removeAnnot(pageId, hit.id);
    } else {
      doc.removeAnnot(pageId, hit.id);
    }
    this.drag.erased++;
  }

  /** Puts the stroke being drawn into its mark, as it is so far; `quiet` while drawing, so only the page repaints. */
  private showStroke(drag: Extract<Drag, { kind: 'ink' }>, stroke: InkStroke, quiet: boolean) {
    const doc = this.doc;
    const pageId = drag.view.ref.id;
    const a = doc?.annots(pageId).find((x) => x.id === drag.id);
    if (!doc || a?.type !== 'ink') return;
    const next = withStrokes(a, drag.base ? [...inkStrokes(drag.base), stroke] : [stroke]);
    if (!next) return;
    doc.updateAnnot(pageId, next, { quiet });
    if (quiet) this.viewer.redraw([pageId]);
  }

  /** The pen is lifted: the stroke is tidied up and kept (one undo step each). */
  private finishInk(drag: Extract<Drag, { kind: 'ink' }>) {
    const doc = this.doc;
    if (!doc) return;
    this.showStroke(drag, tidyStroke({ points: drag.points, ...(drag.pressure ? { pressure: drag.pressure } : {}) }, 0.35), false);
    doc.commit();
    this.lastInk = { pageId: drag.view.ref.id, id: drag.id, at: performance.now() };
  }

  /**
   * The handwriting mark a new stroke here would join: the last one written,
   * if it was moments ago, near here, and in the same pen. So a word or a sum
   * is one mark, not one for every lift of the pen.
   */
  private joinableInk(view: PageView, ux: number, uy: number): InkAnnot | null {
    const last = this.lastInk;
    if (!last || last.pageId !== view.ref.id || performance.now() - last.at > JOIN_MS) return null;
    const a = this.doc?.annots(last.pageId).find((x) => x.id === last.id);
    const s = this.styles.pen;
    if (a?.type !== 'ink' || a.color !== s.color || a.width !== s.width || a.opacity !== s.opacity) return null;
    const b = annotBounds(a);
    const reach = Math.max(36, s.width * 15);
    return ux > b.x - reach && ux < b.x + b.w + reach && uy > b.y - reach && uy < b.y + b.h + reach ? a : null;
  }

  /**
   * A point on the page, moved onto the nearest whole screen pixel (unless
   * Shift says to leave it where the pointer is). A mark whose edges sit on
   * whole pixels has crisp edges at any zoom; one at 3.4px is drawn soft.
   */
  private snapPoint(view: PageView, ux: number, uy: number, free: boolean): Point {
    if (free || !view.viewport) return [ux, uy];
    const [lx, ly] = this.viewer.toLocal(view, ux, uy);
    return view.viewport.convertToPdfPoint(Math.round(lx), Math.round(ly)) as Point;
  }

  /** How far a movement has to be nudged so the moved object's low corner sits on whole pixels. */
  private snapShift(view: PageView, original: Annot | undefined, dx: number, dy: number): Point {
    if (!original || !view.viewport) return [0, 0];
    const b = annotBounds(moveAnnot(original, dx, dy));
    const [sx, sy] = this.snapPoint(view, b.x, b.y + b.h, false);
    return [sx - b.x, sy - (b.y + b.h)];
  }

  /** The same movement, with the object landing on whole pixels. */
  private snapMove(view: PageView, original: Annot, dx: number, dy: number): Annot {
    const [sx, sy] = this.snapShift(view, original, dx, dy);
    const moved = sx === 0 && sy === 0 ? moveAnnot(original, dx, dy) : moveAnnot(original, dx + sx, dy + sy);
    // A picture the page drew stays on the page. Let go above its top edge and
    // it used to end up outside the page: the file drew it where nothing shows,
    // the page kept a hole where it was, and the strip it hung over read as a
    // white band across the top.
    return original.type === 'image' && original.native
      ? (keepOnPage(view, moved as unknown as { x: number; y: number; w: number; h: number }) as unknown as Annot)
      : moved;
  }

  private onPointerMove(e: PointerEvent) {
    const doc = this.doc;
    if (!doc) return;

    // A press with the Edit object tool on the page's own picture lifts it
    // into a mark at the first move, not at the press: a click that only picks
    // something must not leave an undo step. The drag it starts carries the
    // press point, so this same move is the first movement of the picture.
    const lift = this.liftOnMove;
    // a box drawn on the press has not moved yet: what the scan reports under
    // the press still gets its lift, and takes the box with it
    const freshBox = this.drag?.kind === 'marquee' && !this.drag.moved;
    if (lift && (!this.drag || freshBox)) {
      const pick = this.pick;
      if (!pick || pick.pointerId !== lift.pointerId || this.tool !== 'object') {
        this.liftOnMove = null;
      } else {
        const [mx, my] = this.viewer.toUser(lift.view, e.clientX, e.clientY);
        if (Math.hypot(mx - pick.ux, my - pick.uy) * this.viewer.scale >= 3) {
          // the scan has to be in hand before anything can be lifted from it;
          // until then the box keeps drawing and the lift keeps waiting
          if (!this.objectCache.get(lift.view.ref.id)) return;
          this.liftOnMove = null;
          this.liftUnderPointer(lift.view, pick.ux, pick.uy, lift.pointerId);
          if (this.drag) this.onPointerMove(e);
          return;
        }
        return;
      }
    }

    const drag = this.drag;

    if (!drag) {
      this.hover(e);
      return;
    }
    if (drag.kind === 'pan') {
      const c = this.viewer.container;
      c.scrollLeft = drag.left - (e.clientX - drag.x);
      c.scrollTop = drag.top - (e.clientY - drag.y);
      return;
    }

    // A drag that changes the document goes through one frame at a time. A
    // pointer that sends more than one event between two frames would
    // otherwise do the document work, and ask for the repaint, once per event:
    // on a big page that is the stutter the drag is supposed to avoid.
    if (FRAMED_DRAGS.has(drag.kind)) {
      this.queueDragTo(e);
      return;
    }
    this.dragTo(e);
  }

  /** Keeps the newest movement of a drag, to apply it when its frame comes. */
  private queueDragTo(e: PointerEvent) {
    this.queuedDrag = e;
    if (this.queuedDragTimer) return;
    const wait = DRAG_FRAME_MS - (performance.now() - this.lastDragApply);
    if (wait > 0) {
      this.queuedDragTimer = window.setTimeout(() => this.flushQueuedDrag(), wait);
      return;
    }
    this.flushQueuedDrag();
  }

  /** Applies the newest movement now, and starts the next frame's budget. */
  private flushQueuedDrag() {
    if (this.queuedDragTimer) {
      clearTimeout(this.queuedDragTimer);
      this.queuedDragTimer = 0;
    }
    const e = this.queuedDrag;
    this.queuedDrag = null;
    if (!e) return;
    this.lastDragApply = performance.now();
    this.dragTo(e);
  }

  private dropQueuedDrag() {
    if (this.queuedDragTimer) {
      clearTimeout(this.queuedDragTimer);
      this.queuedDragTimer = 0;
    }
    this.queuedDrag = null;
  }

  /** One movement of whatever drag is running. */
  private dragTo(e: PointerEvent) {
    const doc = this.doc;
    const drag = this.drag;
    if (!doc || !drag || drag.kind === 'pan') return;
    const view = drag.view;
    if (!view.viewport) return;
    const pageId = view.ref.id;
    const [ux, uy] = this.viewer.toUser(view, e.clientX, e.clientY);

    switch (drag.kind) {
      case 'marquee': {
        const [ax, ay] = this.viewer.toLocal(view, drag.start[0], drag.start[1]);
        const [bx, by] = this.viewer.toLocal(view, ux, uy);
        Object.assign(drag.el.style, {
          left: `${Math.min(ax, bx)}px`,
          top: `${Math.min(ay, by)}px`,
          width: `${Math.abs(bx - ax)}px`,
          height: `${Math.abs(by - ay)}px`,
        });
        drag.moved = true;
        return;
      }
      case 'move-many': {
        const dx = ux - drag.start[0], dy = uy - drag.start[1];
        if (!drag.moved && Math.hypot(dx, dy) * this.viewer.scale < 3) return;
        drag.moved = true;
        // every mark lands by the same amount, each from where it was at the
        // press, and the group lands on whole pixels together: one mark is
        // snapped, and the rest keep the distance they had from it. Until the
        // release nothing moves: an outline each shows where they will be.
        const [sx, sy] = e.shiftKey ? [0, 0] : this.snapShift(view, drag.originals[0], dx, dy);
        drag.targets = drag.originals.map((original) => moveAnnot(original, dx + sx, dy + sy));
        this.showMoveGhost(view, drag.originals, drag.targets);
        return;
      }
      case 'move': {
        const dx = ux - drag.start[0], dy = uy - drag.start[1];
        if (!drag.moved && Math.hypot(dx, dy) * this.viewer.scale < 3) return;
        drag.moved = true;
        // The mark stays where it is and an outline goes where the pointer is.
        // Nothing in the document changes until the pointer comes up, so a drag
        // costs one update and one commit instead of one of each per frame.
        drag.target = e.shiftKey ? moveAnnot(drag.original, dx, dy) : this.snapMove(view, drag.original, dx, dy);
        this.showMoveGhost(view, [drag.original], [drag.target]);
        break;
      }
      case 'turn': {
        // like turning a dial: the picture follows the pointer around its centre
        const [px, py] = this.viewer.local(view, e.clientX, e.clientY);
        const swept = (Math.atan2(py - drag.centre[1], px - drag.centre[0]) - drag.start) * (180 / Math.PI);
        let shown = clockwiseDegrees(drag.original.angle) + swept;
        let snapped = false;
        if (e.shiftKey) {
          shown = Math.round(shown / 15) * 15; // Shift: steps of 15°
          snapped = true;
        } else {
          // the guide lines catch it when it's close to straight or a diagonal
          const nearest = Math.round(shown / 45) * 45;
          if (Math.abs(shown - nearest) < 3) {
            shown = nearest;
            snapped = true;
          }
        }
        Object.assign(turnGuide, { pointer: [px, py], snapped });
        doc.updateAnnot(pageId, turnImage(drag.original, -shown));
        break;
      }
      case 'handle': {
        const original = drag.original;
        // pictures and handwriting keep their shape unless Shift is held; boxes the other way round.
        // The middle of a picture's side is the one handle that stretches a
        // single axis, so it never keeps the shape whatever the modifier says.
        const keepRatio = original.type === 'image' || original.type === 'ink' ? !e.shiftKey : e.shiftKey;
        // the handle lands on whole pixels, so the edge it moves is crisp on
        // screen; Shift puts it wherever the pointer is, to the pixel
        const [hx, hy] = this.snapPoint(view, ux, uy, e.shiftKey);
        // a turned picture is resized on its own frame: its box is only what it
        // covers, so a side of that box is not a side of the picture
        const turned = original.type === 'image' && !original.native && (original.angle || 0) % 360 !== 0;
        // a text box's eight squares all go through the box's own resize: the
        // side bars set its width like the corners do. The picture's side
        // handles come first in the index order, and sending a text box's
        // indices there left the four edge squares doing nothing at all.
        const textBox = original.type === 'text' || original.type === 'replace';
        const shaped = turned
          ? dragPictureFrame(original, drag.index, hx, hy, keepRatio)
          : !textBox && drag.index >= PICTURE_SIDE_START
            ? dragPictureSide(original, drag.index, hx, hy)
            : dragHandle(original, drag.index, hx, hy, keepRatio);
        // a text box waits for the release: its words would otherwise re-wrap
        // on every frame of the drag, so only the outline follows the pointer
        if (original.type === 'text' || original.type === 'replace') {
          this.resizeTarget = shaped;
          this.showResizeGhost(drag.view, shaped);
          break;
        }
        doc.updateAnnot(pageId, shaped);
        break;
      }
      case 'ink': {
        // every sample since the last event (fast writing has many), so letters stay joined and curves stay round
        const events = e.getCoalescedEvents?.() ?? [e];
        for (const ev of events.length ? events : [e]) {
          drag.points.push(this.viewer.toUser(view, ev.clientX, ev.clientY));
          drag.pressure?.push(ev.pressure || 0.5);
        }
        // and a little of where the pen is about to go, drawn now and
        // replaced by where it really goes, so the ink keeps up with the tip
        const ahead = (e.getPredictedEvents?.() ?? []).slice(0, 2).map((ev) => this.viewer.toUser(view, ev.clientX, ev.clientY));
        const lastPress = drag.pressure?.[drag.pressure.length - 1] ?? 0.5;
        this.showStroke(drag, {
          points: [...drag.points, ...ahead],
          ...(drag.pressure ? { pressure: [...drag.pressure, ...ahead.map(() => lastPress)] } : {}),
        }, true);
        break;
      }
      case 'box': {
        const a = doc.annots(pageId).find((x) => x.id === drag.id);
        if (!a || !('w' in a)) break;
        let [x1, y1] = [ux, uy];
        if (e.shiftKey && (a.type === 'rect' || a.type === 'ellipse')) {
          const side = Math.max(Math.abs(ux - drag.start[0]), Math.abs(uy - drag.start[1]));
          x1 = drag.start[0] + Math.sign(ux - drag.start[0] || 1) * side;
          y1 = drag.start[1] + Math.sign(uy - drag.start[1] || 1) * side;
        }
        doc.updateAnnot(pageId, { ...a, ...normBox(drag.start[0], drag.start[1], x1, y1) });
        break;
      }
      case 'line': {
        const a = doc.annots(pageId).find((x) => x.id === drag.id);
        if (!a || (a.type !== 'line' && a.type !== 'arrow')) break;
        let [x2, y2] = [ux, uy];
        if (e.shiftKey) {
          // snap to 45° steps
          const angle = Math.round(Math.atan2(uy - drag.start[1], ux - drag.start[0]) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(ux - drag.start[0], uy - drag.start[1]);
          x2 = drag.start[0] + Math.cos(angle) * len;
          y2 = drag.start[1] + Math.sin(angle) * len;
        }
        doc.updateAnnot(pageId, { ...a, x2, y2 });
        break;
      }
      case 'erase':
        // every sample, so a quick rub doesn't skip over strokes
        for (const ev of e.getCoalescedEvents?.() ?? [e]) this.eraseAt(view, ...this.viewer.toUser(view, ev.clientX, ev.clientY));
        break;
      case 'linkbox':
      case 'textbox':
      case 'crop': {
        const [ax, ay] = this.viewer.toLocal(view, drag.start[0], drag.start[1]);
        const [bx, by] = this.viewer.toLocal(view, ux, uy);
        Object.assign(drag.el.style, {
          left: `${Math.min(ax, bx)}px`, top: `${Math.min(ay, by)}px`,
          width: `${Math.abs(bx - ax)}px`, height: `${Math.abs(by - ay)}px`,
        });
        break;
      }
    }
  }

  private onPointerUp(e: PointerEvent) {
    // a middle click starts a scroll that runs by itself (see auto-scroll.ts):
    // the button going up is the click, so nothing scrolls while it is held
    if (e.button === 1) {
      if (this.doc) {
        this.autoScroll?.stop();
        this.autoScroll = startAutoScroll(this.viewer.container, e.clientX, e.clientY);
      }
      return;
    }
    // the last movement is the one the pointer lifts at, even when the frame it
    // would have been applied in never came
    if (this.drag && FRAMED_DRAGS.has(this.drag.kind)) {
      this.queuedDrag = e;
      this.flushQueuedDrag();
    }
    const doc = this.doc;
    const drag = this.drag;
    this.pick = null;
    this.liftOnMove = null;
    this.drag = null;
    this.viewer.endLive();
    this.viewer.container.classList.remove('panning');
    if (drag?.kind === 'move' && drag.composite) this.holdComposite(drag.view);
    if (!doc || !drag || drag.kind === 'pan') return;
    const pageId = drag.view.ref.id;

    if (drag.kind === 'linkbox') {
      drag.el.remove();
      const [ux, uy] = this.viewer.toUser(drag.view, e.clientX, e.clientY);
      let box = normBox(drag.start[0], drag.start[1], ux, uy);
      if (box.w * this.viewer.scale < 4 || box.h * this.viewer.scale < 4) {
        // a click with no drag makes a box the size of a line of text, the way
        // a click with the form field tool does
        box = { x: drag.start[0], y: drag.start[1] - DEFAULT_LINK_HEIGHT, w: DEFAULT_LINK_WIDTH, h: DEFAULT_LINK_HEIGHT };
      }
      this.dispatchEvent(new CustomEvent<{ pageId: string; box: Box }>('link-created', { detail: { pageId, box } }));
      return;
    }

    if (drag.kind === 'textbox') {
      drag.el.remove();
      const [ux, uy] = this.viewer.toUser(drag.view, e.clientX, e.clientY);
      let box = normBox(drag.start[0], drag.start[1], ux, uy);
      // a click with no drag makes a box as wide as a short paragraph
      if (box.w * this.viewer.scale < 8 || box.h * this.viewer.scale < 8) {
        box = { x: drag.start[0], y: drag.start[1], w: DEFAULT_TEXTBOX_WIDTH, h: 0 };
      }
      this.newTextboxAt(drag.view, box);
      return;
    }

    if (drag.kind === 'crop') {
      const [ux, uy] = this.viewer.toUser(drag.view, e.clientX, e.clientY);
      const box = normBox(drag.start[0], drag.start[1], ux, uy);
      if (box.w * this.viewer.scale < 12 || box.h * this.viewer.scale < 12) {
        drag.el.remove();
        return;
      }
      // the app asks which pages to crop, then removes the outline
      this.dispatchEvent(new CustomEvent<{ pageId: string; box: Box; el: HTMLElement }>('crop', { detail: { pageId, box, el: drag.el } }));
      return;
    }

    switch (drag.kind) {
      case 'move-many':
        // one undo step for the whole group, however many marks moved: the
        // outlines become the places, and only then does the document change
        if (drag.moved) {
          for (const target of drag.targets ?? []) doc.updateAnnot(pageId, target);
          if (drag.originals.length) doc.commit();
        }
        // a click on one of several leaves just that one selected, so the Delete
        // that follows takes the mark the press landed on, not the whole group
        else this.select(drag.pressed);
        this.clearMoveGhost();
        break;
      case 'marquee': {
        drag.el.remove();
        const [ux, uy] = this.viewer.toUser(drag.view, e.clientX, e.clientY);
        const box = normBox(drag.start[0], drag.start[1], ux, uy);
        // a box that never travelled is a click: it clears what was selected
        // and catches nothing, rather than selecting a hairline
        if (box.w * this.viewer.scale < 4 && box.h * this.viewer.scale < 4) {
          if (this.tool === 'object') this.setObjectSelections([]);
          else this.select(null);
          break;
        }
        if (this.tool === 'object') {
          const objects = this.objectCache.get(pageId) ?? [];
          // fully inside, never touching: the page itself is an object (a
          // full-page white rectangle), and a box that only had to touch would
          // select the page every time
          const inside = (b: { x: number; y: number; w: number; h: number }): boolean =>
            b.x >= box.x - 0.5 && b.y >= box.y - 0.5 && b.x + b.w <= box.x + box.w + 0.5 && b.y + b.h <= box.y + box.h + 0.5;
          const caught = matching(objects, this.objectFilter).filter((o) => inside(o.box));
          this.setObjectSelections(caught.map((o) => ({
            pageId, kind: o.kind, box: this.whereItIs(pageId, o.box), unavailable: !!o.unavailable, image: o.image,
          })));
          break;
        }
        // his own marks: everything the box touched, not only what it swallowed
        const touched = doc.annots(pageId)
          .filter((a) => boxesMeet(annotBounds(a), box))
          .map((a) => ({ pageId, id: a.id }));
        this.selectMany(touched);
        break;
      }
      case 'move': {
        // The outline's last place. A press that comes back to within the
        // distance that starts a move is a click that picks something, however
        // far it wandered on the way: the file keeps what it had and no undo
        // step is made, or a stray point of drift would sit in his undo list.
        const landed = drag.target ?? drag.original;
        const at = landed as unknown as { x: number; y: number };
        const from = drag.original as unknown as { x: number; y: number };
        const jiggled = drag.moved && Math.hypot(at.x - from.x, at.y - from.y) * this.viewer.scale < 3;
        if (drag.moved && !jiggled) {
          // the one place the mark moves: the outline's last place, in a single
          // step, so one undo puts it back where it was
          // a picture the page itself drew has no pixels of its own until the
          // mark needs them; they are cut from the page once, here, instead of
          // once a frame while it was dragged
          if (drag.hidden) this.holdPicture(drag.view, drag.original);
          // A carried shape is not taken out and drawn again: the file keeps
          // its own path and the save translates it, so what he gets is the
          // same rectangle, not a picture of one.
          if (drag.original.type === 'image' && drag.original.shapeCover) {
            const cover = doc.annots(pageId).find((x) => x.id === (drag.original as ImageAnnot).shapeCover);
            if (cover && cover.type === 'redact') {
              doc.updateAnnot(pageId, { ...cover, objectMove: { dx: at.x - from.x, dy: at.y - from.y } });
            }
            // The picture carried the shape only while the drag lasted. It goes
            // before the move is recorded, so the undo step holds the move and
            // nothing else: no picture of the band is left in the file, and one
            // Ctrl+Z puts the shape back where it was.
            doc.removeAnnot(pageId, drag.original.id);
            this.forgetPictures(pageId);
            doc.commit();
            this.viewer.redraw([pageId]);
            // the shape is not where the file had it any more: read the page
            // again, after the redraw, or the next press finds it at its old
            // box (under the move record) and picks the words lying there
            this.forgetObjects(pageId);
            this.setObjectSelection(null);
            this.clearMoveGhost();
            break;
          }
          doc.updateAnnot(pageId, landed);
          doc.commit();
          if (drag.hidden) this.settleHidden(drag);
        } else if (drag.hidden) {
          // the picture was taken out of the page for the drag and the drop
          // left it where it was (dropped outside the page, or pressed and let
          // go without moving). The page must draw it again and the mark that
          // never moved must go, or what is left on screen is the mark's own
          // cut-out of the page: a soft copy of the picture over a page that no
          // longer has it, with the page's margin hanging over its edge.
          const a = doc.annots(pageId).find((x) => x.id === drag.original.id);
          if (a) doc.removeAnnot(pageId, a.id);
          this.viewer.setHidden(pageId, null);
          this.forgetPictures(pageId);
          this.viewer.redraw([pageId]);
          this.setObjectSelection(null);
        } else if (drag.editOnClick) {
          const a = doc.annots(pageId).find((x) => x.id === drag.original.id);
          if (a && (a.type === 'text' || a.type === 'replace')) {
            this.select(null);
            this.text.start(drag.view, a);
          }
        }
        this.clearMoveGhost();
        break;
      }
      case 'turn':
        turnGuide.active = false;
        doc.commit();
        this.viewer.redraw([pageId]);
        break;
      case 'handle':
      case 'erase':
        if (this.resizeTarget) {
          // let go: the box takes the shape the outline showed, and the words
          // settle into it in one step
          doc.updateAnnot(pageId, this.resizeTarget);
          this.clearResizeGhost();
        }
        doc.commit();
        if (drag.kind === 'handle' && this.gripFrom) {
          // a grip drag leaves the typing session open: the caret goes back
          // where it was, and the grips follow the box's new ends
          this.gripFrom = null;
          this.layoutGrips();
          this.text.layout();
          this.text.refocus();
        }
        break;
      case 'ink':
        this.finishInk(drag);
        break;
      case 'box': {
        const a = doc.annots(pageId).find((x) => x.id === drag.id);
        const box = a ? annotBounds(a) : null;
        const tooSmall = !a || !box || box.w * this.viewer.scale < 4 || box.h * this.viewer.scale < 4;
        if (tooSmall && a && (a.type === 'rect' || a.type === 'ellipse')) {
          // a plain click drops a default-sized shape
          doc.updateAnnot(pageId, { ...a, x: a.x - 40, y: a.y - 30, w: 80, h: 60 });
        } else if (tooSmall && a?.type === 'field') {
          const [w, h] = FIELD_SIZES[a.kind];
          doc.updateAnnot(pageId, { ...a, y: a.y - h, w, h });
        } else if (tooSmall) {
          doc.removeAnnot(pageId, drag.id);
          doc.revert();
          return;
        }
        doc.commit();
        if (a && (a.type === 'rect' || a.type === 'ellipse' || a.type === 'field')) this.select({ pageId, id: a.id });
        break;
      }
      case 'line': {
        const a = doc.annots(pageId).find((x) => x.id === drag.id);
        if (a && (a.type === 'line' || a.type === 'arrow') && Math.hypot(a.x2 - a.x1, a.y2 - a.y1) * this.viewer.scale < 4) {
          doc.removeAnnot(pageId, drag.id);
          doc.revert();
          return;
        }
        doc.commit();
        if (a) this.select({ pageId, id: a.id });
        break;
      }
    }
  }

  cancelDrag() {
    this.dropQueuedDrag();
    this.pick = null;
    this.liftOnMove = null;
    this.dragComposite.stop();
    turnGuide.active = false;
    // the page drew itself without a picture for a drag that is now undone
    if (this.drag?.kind === 'move' && this.drag.hidden) this.viewer.setHidden(this.drag.view.ref.id, null);
    if (this.drag?.kind === 'crop' || this.drag?.kind === 'linkbox' || this.drag?.kind === 'textbox') this.drag.el.remove();
    // a stroke the system interrupted keeps what was written so far
    else if (this.drag?.kind === 'ink') this.finishInk(this.drag);
    // a text box's drag only ever drew an outline, so there is nothing in the
    // document to put back and the commit before it is still the right one
    else if (this.drag && this.drag.kind !== 'pan' && this.drag.kind !== 'move' && this.drag.kind !== 'move-many' && !this.resizeTarget) this.doc?.revert();
    this.clearResizeGhost();
    this.clearMoveGhost();
    this.drag = null;
    this.viewer.endLive();
    this.viewer.container.classList.remove('panning');
  }

  /**
   * Opens a new, empty text box with the caret where the pointer is, in the
   * Text tool's style. The style carries an alignment only when he picked one
   * in the bar; without one the box takes the edge of the first letter typed,
   * so an Arabic box ends on the right and an English one on the left.
   */
  private newTextAt(view: PageView, clientX: number, clientY: number, kind: 'text' | 'typewriter' = 'text') {
    const doc = this.doc!;
    const s = this.styles.text;
    const angle = doc.displayRotation(view.ref);
    // put the caret where the click was, roughly centred on the line
    const [ox, oy] = this.viewer.toUser(view, clientX - 2, clientY - s.size * this.viewer.scale * 0.6);
    // The Typewriter is the pen with nothing round it: no fill and no frame,
    // and no width of its own, so the words run on as far as they are typed.
    const plain = kind === 'typewriter' ? { background: null, border: null } : {};
    const annot: TextAnnot = { id: newId('txt'), type: 'text', x: ox, y: oy, angle, text: '', ...s, ...plain };
    if (kind === 'typewriter') delete annot.wrap;
    doc.addAnnot(view.ref.id, annot);
    this.text.start(view, annot, { isNew: true });
  }

  /**
   * A Text box: the words wrap to the width that was dragged out, and a line
   * goes round the box. It is a text mark like any other - moved, restyled and
   * deleted the same way - with a frame round it.
   */
  private newTextboxAt(view: PageView, box: Box) {
    const doc = this.doc!;
    const s = this.styles.text;
    const angle = doc.displayRotation(view.ref);
    const annot: TextAnnot = {
      id: newId('txt'), type: 'text',
      // a text mark's y is the top of its first line, and a box's top is its
      // low edge plus its height
      x: box.x, y: box.y + box.h, angle, text: '',
      ...s,
      wrap: Math.max(MIN_TEXT_WIDTH, box.w),
      border: { color: s.color, width: 1 },
    };
    doc.addAnnot(view.ref.id, annot);
    this.text.start(view, annot, { isNew: true });
  }

  /**
   * A callout: the click is where the pointer touches, and the box floats up
   * and to the left of it so the pointer has room to be seen. Its words decide
   * its edge the same way a text box's do.
   */
  private newCalloutAt(view: PageView, clientX: number, clientY: number) {
    const doc = this.doc!;
    const s = this.styles.text;
    const angle = doc.displayRotation(view.ref);
    const [tx, ty] = this.viewer.toUser(view, clientX, clientY);
    const [ox, oy] = this.viewer.toUser(view, clientX - 150, clientY - s.size * this.viewer.scale * 3);
    const annot: CalloutAnnot = { id: newId('cal'), type: 'callout', x: ox, y: oy, angle, text: '', tip: [tx, ty] as [number, number], ...s };
    doc.addAnnot(view.ref.id, annot);
    this.text.start(view, annot, { isNew: true });
  }

  private onDoubleClick(e: MouseEvent) {
    if (this.tool !== 'select' || !this.doc || (e.target as HTMLElement).closest(TYPED_INTO)) return;
    // the page under the pointer, not the element the event names: the first
    // click of a double-click can redraw the page, and then the second one
    // lands on the viewport behind it rather than on the page
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.closest('.page')) ?? (e.target as HTMLElement);
    const view = this.viewer.viewAt(under);
    if (!view?.viewport) return;
    const [ux, uy] = this.viewer.toUser(view, e.clientX, e.clientY);
    const hit = this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace' || a.type === 'callout');
    if (hit && (hit.type === 'text' || hit.type === 'replace' || hit.type === 'callout')) {
      this.select(null);
      this.text.start(view, hit);
      return;
    }
    if (this.topmostAt(view, ux, uy)) return;
    // a double-click on the page's own words opens them for editing, the way
    // the Select tool's hint promises (startEditTextAt is what the Edit text
    // tool uses). On an empty part of the page it starts a text box there, and
    // once you've typed you're back to selecting (the tool never changed)
    if (this.onPageWords(e)) {
      window.getSelection()?.removeAllRanges();
      this.startEditTextAt(view, ux, uy);
      e.preventDefault();
      return;
    }
    if (selectWordAt(e)) return;
    window.getSelection()?.removeAllRanges();
    this.newTextAt(view, e.clientX, e.clientY);
    e.preventDefault();
  }

  /** Whether a point is on the page's own words (between two of them counts). */
  private onPageWords(e: MouseEvent): boolean {
    const under = document.elementsFromPoint(e.clientX, e.clientY);
    return under.some((el) => el.matches('.page-text-layer span') && el.textContent?.trim());
  }

  // --- hover feedback -------------------------------------------------------------

  /**
   * What the pointer is over, on the selected picture: which of Select's eight
   * handles, and so which way it would stretch the picture. Read off the screen
   * rather than off the page's own coordinates, so a page turned on its side
   * still points the right way. The object tool's four corners keep the plain
   * diagonal arrow they have always had.
   */
  private gripCursor(view: PageView, handle: number): string {
    const a = this.selectedAnnot();
    if (handle < 0 || !a) return 'handle';
    // a text box is widened by its two ends, never by a corner
    if (a.type === 'text' || a.type === 'replace' || a.type === 'callout') return 'side';
    const b = annotBounds(a);
    // the handles the tool actually shows for this mark, so the pointer agrees
    // with the block under it: Select's eight on a picture he placed, and the
    // four corners every other box mark (and Edit object's picture) has
    const points = this.tool === 'select' && a.type === 'image' && !a.native ? pictureFrame(a) : handlesFor(a);
    const at = points[handle];
    if (!at) return 'handle';
    const [hx, hy] = this.viewer.toLocal(view, at[0], at[1]);
    const [cx, cy] = this.viewer.toLocal(view, b.x + b.w / 2, b.y + b.h / 2);
    const dx = hx - cx, dy = hy - cy;
    // the way out from the middle is the way this handle stretches: along one
    // axis on a side, along a diagonal on a corner. The nearest of the four
    // pointers the browser has is the one that says it, which is what a turned
    // picture needs too (a side at 30° is nearer the diagonal than the axis)
    const across = Math.abs(dx), down = Math.abs(dy);
    if (down < across * 0.4) return 'handle-ew';
    if (across < down * 0.4) return 'handle-ns';
    return dx * dy > 0 ? 'handle-nwse' : 'handle-nesw';
  }

  private clearHover() {
    this.hoverOutline?.remove();
    this.hoverOutline = null;
  }

  private hover(e: PointerEvent) {
    const view = this.viewer.viewAt(e.target);
    const container = this.viewer.container;
    if (!view?.viewport) {
      this.clearHover();
      return;
    }

    if (this.placement) {
      this.showGhost(view, e.clientX, e.clientY);
      return;
    }

    const [ux, uy] = this.viewer.toUser(view, e.clientX, e.clientY);

    if (this.tool === 'select' || this.tool === 'object') {
      // the picture a press is heading for is read on the way, not on the press
      this.warmImageScan(view);
      const onTurn = !!this.turnHandleAt(view, e.clientX, e.clientY);
      const handle = onTurn ? -1 : this.handleAt(view, e.clientX, e.clientY);
      const onHandle = handle >= 0;
      const onAnnot = !onTurn && !onHandle && !!this.topmostAt(view, ux, uy);
      // a text box's four corners resize it, and each says which way
      const sideways = false;
      // a picture's eight handles each say which way they stretch it; the
      // object tool's four corners keep the one diagonal arrow
      const grip = this.gripCursor(view, handle);
      container.dataset.hover = onTurn ? 'turn' : sideways ? 'side' : onHandle ? grip : onAnnot ? 'annot' : '';
      return;
    }

    if (this.tool === 'hand' || this.tool === 'link') {
      const onLink = !!this.topmostAt(view, ux, uy, (a) => a.type === 'link');
      container.dataset.hover = onLink ? 'link' : '';
      return;
    }

    if (this.tool === 'text' || this.tool === 'edit-text') {
      const onText = !this.text.active && !!this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace');
      const onEnd = this.tool === 'text' && !this.text.active && this.handleAt(view, e.clientX, e.clientY) >= 0;
      container.dataset.hover = onEnd ? 'side' : onText ? 'annot' : '';
      if (this.tool === 'text') return;
    }

    if (this.tool === 'edit-text' && !this.text.active) {
      if (this.topmostAt(view, ux, uy, (a) => a.type === 'text' || a.type === 'replace')) {
        this.clearHover();
        return;
      }
      void textRuns(view).then((runs) => {
        const run = runAt(runs, ux, uy, this.tolerance());
        if (!run || this.tool !== 'edit-text') {
          this.clearHover();
          return;
        }
        if (this.doc) void originalFamily(this.doc, view, run); // warm up the font for the click
        const box = runBox(run);
        const [ax, ay] = this.viewer.toLocal(view, box.x, box.y);
        const [bx, by] = this.viewer.toLocal(view, box.x + box.w, box.y + box.h);
        if (!this.hoverOutline) {
          this.hoverOutline = document.createElement('div');
          this.hoverOutline.className = 'text-hover';
        }
        if (this.hoverOutline.parentElement !== view.overlay) view.overlay.append(this.hoverOutline);
        Object.assign(this.hoverOutline.style, {
          left: `${Math.min(ax, bx)}px`,
          top: `${Math.min(ay, by)}px`,
          width: `${Math.abs(bx - ax)}px`,
          height: `${Math.abs(by - ay)}px`,
        });
      });
    }
  }

  // --- keyboard --------------------------------------------------------------------

  private onKeyDown(e: KeyboardEvent) {
    if (isModalOpen()) return;
    const target = e.target as HTMLElement;
    const typing = target.closest('input, textarea, select, [contenteditable="true"]');
    if (typing) return;
    const mod = e.metaKey || e.ctrlKey;

    if (e.key === ' ' && !this.spaceDown) {
      this.spaceDown = true;
      if (this.tool !== 'hand') {
        this.toolBeforeSpace = this.tool;
        this.viewer.container.dataset.tool = 'hand';
      }
      e.preventDefault();
      return;
    }

    if (e.key === 'Enter' && this.polygon) {
      this.finishPolygon(true);
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      // a drag under way is the first thing Escape is for: it goes back
      if (this.cancelDragInProgress()) return;
      if (this.cancelGripDrag()) return;
      if (this.polygon) this.finishPolygon(false);
      else if (this.placement) this.setTool('select');
      else if (this.objectSelection) this.setObjectSelection(null);
      else if (this.selection) this.select(null);
      else if (this.tool !== 'select') this.setTool('select');
      return;
    }

    if (e.key === 'Tab' && this.tool === 'object' && !mod) {
      const pageId = this.objectSelection?.pageId ?? this.viewer.currentPageId ?? this.doc?.pages[0]?.id;
      const view = pageId ? this.viewer.views.get(pageId) : null;
      if (!view) return;
      e.preventDefault();
      this.cycleObject(view, e.shiftKey ? -1 : 1);
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && (this.selection || this.objectSelection)) {
      e.preventDefault();
      if (this.objectSelections.length > 1) this.deleteObjects();
      else if (this.objectSelection) this.deleteObject();
      else this.deleteSelected();
      return;
    }

    if (e.key.startsWith('Arrow') && this.selection && !mod) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      this.nudge(dx, dy);
      return;
    }

    // copy/cut/paste/undo arrive through the menu, and the tools' letters
    // through the shortcuts (see app.ts), so they can be changed
  }

  private onKeyUp(e: KeyboardEvent) {
    if (e.key === ' ' && this.spaceDown) {
      this.spaceDown = false;
      this.viewer.container.dataset.tool = this.toolBeforeSpace ?? this.tool;
      this.toolBeforeSpace = null;
    }
    if (e.key.startsWith('Arrow') && this.selection) this.doc?.commit();
  }

  /** Bounds of the selection in client pixels, for positioning popovers. */
  selectionRect(): DOMRect | null {
    const a = this.selectedAnnot();
    const view = this.selection && this.viewer.views.get(this.selection.pageId);
    if (!a || !view?.viewport) return null;
    const b = annotBounds(a);
    const [x0, y0] = this.viewer.toLocal(view, b.x, b.y);
    const [x1, y1] = this.viewer.toLocal(view, b.x + b.w, b.y + b.h);
    const r = view.el.getBoundingClientRect();
    return new DOMRect(r.left + Math.min(x0, x1), r.top + Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  }
}

export function styleGroupFor(type: Annot['type']): keyof ToolStyles {
  switch (type) {
    case 'ink': return 'pen';
    case 'highlight':
    case 'markup': return 'highlight';
    case 'rect':
    case 'ellipse':
    case 'cloud': return 'shape';
    case 'line':
    case 'arrow':
    case 'poly': return 'line';
    case 'whiteout': return 'whiteout';
    case 'redact': return 'redact';
    case 'note': return 'note';
    case 'stamp': return 'stamp';
    case 'field': return 'field';
    case 'link': return 'link';
    default: return 'text';
  }
}

/**
 * The box the save takes a replaced picture out of the file with: a point
 * wider on every side, so no rim of the old picture is left behind at the
 * edge, and never past the edge of the page. The picture that replaces it is
 * drawn over the box, so the extra width only ever shows where the old
 * picture's own rim was.
 */
function coverBox(doc: EditorDoc, pageId: string, box: Box): Box & { color: string } {
  const page = doc.page(pageId);
  const area = page ? doc.viewBox(page) : null;
  const pad = 1;
  const x0 = area ? Math.max(area.x, box.x - pad) : box.x - pad;
  const y0 = area ? Math.max(area.y, box.y - pad) : box.y - pad;
  const x1 = area ? Math.min(area.x + area.w, box.x + box.w + pad) : box.x + box.w + pad;
  const y1 = area ? Math.min(area.y + area.h, box.y + box.h + pad) : box.y + box.h + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, color: '#ffffff' };
}

/** `box` without the part `cut` covers: the pieces that are left, up to four. */
export function subtractBox(box: Box, cut: Box): Box[] {
  const ix0 = Math.max(box.x, cut.x);
  const iy0 = Math.max(box.y, cut.y);
  const ix1 = Math.min(box.x + box.w, cut.x + cut.w);
  const iy1 = Math.min(box.y + box.h, cut.y + cut.h);
  if (ix1 <= ix0 || iy1 <= iy0) return [box];
  const out: Box[] = [];
  if (ix0 > box.x) out.push({ x: box.x, y: box.y, w: ix0 - box.x, h: box.h });
  if (ix1 < box.x + box.w) out.push({ x: ix1, y: box.y, w: box.x + box.w - ix1, h: box.h });
  if (iy0 > box.y) out.push({ x: ix0, y: box.y, w: ix1 - ix0, h: iy0 - box.y });
  if (iy1 < box.y + box.h) out.push({ x: ix0, y: iy1, w: ix1 - ix0, h: box.y + box.h - iy1 });
  return out.filter((b) => b.w > 0.01 && b.h > 0.01);
}

/** A box moved so that all of it is still on the page, however far it was dragged. */
function keepOnPage<T extends { x: number; y: number; w: number; h: number }>(view: PageView, a: T): T {
  const box = view.pdfPage?.view;
  if (!box || box.length < 4) return a;
  const x0 = Math.min(box[0], box[2]), y0 = Math.min(box[1], box[3]);
  const x1 = Math.max(box[0], box[2]), y1 = Math.max(box[1], box[3]);
  const x = Math.min(Math.max(a.x, x0), Math.max(x0, x1 - a.w));
  const y = Math.min(Math.max(a.y, y0), Math.max(y0, y1 - a.h));
  return x === a.x && y === a.y ? a : { ...a, x, y };
}
