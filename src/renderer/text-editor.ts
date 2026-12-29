// SPDX-License-Identifier: GPL-3.0-or-later
import { t } from '../shared/i18n';
import type { EditorDoc } from './document';
import { keyOf } from './shortcuts';
import { boxLines, cssFont, leadingOf, LINE_HEIGHT, measureText } from './fonts';
import { MIN_TEXT_WIDTH, roomAlong, userToFrame } from './geometry';
import type { CalloutAnnot, ReplaceAnnot, TextAnnot } from './types';
import { firstStrongAlign, restingAlign } from './text-align';
import type { PageView, Viewer } from './viewer';

type Editable = TextAnnot | ReplaceAnnot | CalloutAnnot;

/**
 * The edit box lays its lines out at the page's own line height, so the words
 * are spaced while they are typed exactly as they will be on the page: the box
 * on screen is the box in the file. It used to be 1.6 to give Arabic dots and
 * vowel marks room, which made the typed words sit further apart than the page
 * would draw them - the editor was comfortable and wrong. A glyph that reaches
 * into the line above now reaches in the editor too, because it reaches on the
 * page.
 */
/** The same for a mark that carries its own spacing: the box follows the page. */
const boxLineHeight = (annot: { leading?: number }) => leadingOf(annot);
const boxLift = (annot: { leading?: number }) => (boxLineHeight(annot) - LINE_HEIGHT) / 2;

/**
 * Edits text in place with a borderless <textarea> laid exactly over where
 * the text will be drawn. While it's open the canvas skips that annotation,
 * so you only ever see one copy of the words.
 */

export class TextEditor {
  private area: HTMLTextAreaElement | null = null;
  private view: PageView | null = null;
  private pageId = '';
  private annotId = '';
  private isNew = false;
  /** How an opened line looked to start with, so a style-only change still counts. */
  private startLook = '';
  /**
   * A new box whose edge is not decided yet: the first strong letter typed
   * picks it (Arabic right, English left). It stops being true as soon as a
   * letter decides it or he picks an edge in the bar himself.
   */
  private followsText = false;
  /** The mark's words with their own line breaks, when the edit only appended. */
  private keptText: string | null = null;
  /** The paragraph mark as it opened, so later keystrokes still compare with it. */
  private origReplace: ReplaceAnnot | null = null;
  private onDone: (() => void) | null = null;
  /** Told whenever editing ends; `byKey` is true for Esc or Ctrl+Enter. */
  /** Ctrl+B / I / U while typing; the editor turns these into style changes. */
  onStyleKey: ((name: 'bold' | 'italic' | 'underline') => void) | null = null;
  /** The box's own undo history: one entry per change, so Ctrl+Z takes back a character at a time. */
  private undo: { value: string; start: number; end: number }[] = [];
  private redo: { value: string; start: number; end: number }[] = [];
  /** The value and selection before the last change, for the box's own undo. */
  private lastValue: string | null = null;
  private lastStart = 0;
  private lastEnd = 0;
  /** Told when a box opens for typing. */
  onStarted: (() => void) | null = null;
  onFinished: ((info: { pageId: string; id: string; kept: boolean; byKey: boolean }) => void) | null = null;

  constructor(private viewer: Viewer, private getDoc: () => EditorDoc | null) {}

  /** Called after the box is laid out, so anything drawn at its ends follows. */
  onLayout: (() => void) | null = null;
  /** Told when the first letter typed has decided the box's edge, so the bar can show it. */
  onAlignChosen: (() => void) | null = null;
  /** Takes Escape before it ends the session; returns true when it has handled it. */
  onEscape: (() => boolean) | null = null;

  get active() {
    return this.area !== null;
  }

  get editingId() {
    return this.annotId;
  }

  isEditing(id: string) {
    return this.active && this.annotId === id;
  }

  private current(): Editable | null {
    const a = this.getDoc()?.annots(this.pageId).find((x) => x.id === this.annotId);
    return a && (a.type === 'text' || a.type === 'replace' || a.type === 'callout') ? a : null;
  }

  start(view: PageView, annot: Editable, options: { isNew?: boolean; selectAll?: boolean; onDone?: () => void; caretAt?: { x: number; y: number } } = {}) {
    this.finish();
    this.view = view;
    this.pageId = view.ref.id;
    this.annotId = annot.id;
    this.isNew = !!options.isNew;
    // a box that opens with no alignment of its own starts on the side its
    // words will belong to; an alignment already on the pen is his own choice
    // and stays
    this.followsText = this.isNew && !annot.align;
    this.startLook = look(annot);
    this.keptText = null;
    this.origReplace = annot.type === 'replace' && annot.wrap ? annot : null;
    this.onDone = options.onDone ?? null;

    const area = document.createElement('textarea');
    area.className = 'text-editor';
    area.spellcheck = true;
    area.value = annot.text;
    area.setAttribute('aria-label', t('Text'));
    // each line takes its own direction (Arabic right to left, English left to
    // right), and the box opens on the paragraph's own edge: an Arabic
    // paragraph sits at the right, a centred one in the middle, and only a
    // left-aligned one starts at the left. A new, empty box has no words yet,
    // so it opens on the interface's own edge. The box is where the words are
    // edited; how they are drawn on the page is the page's business and does
    // not change here.
    area.dir = 'auto';
    area.style.unicodeBidi = 'plaintext';
    area.style.textAlign = restingAlign(annot);
    this.undo = [];
    this.redo = [];
    this.lastValue = area.value;
    area.addEventListener('input', () => {
      // the state before this change, so the box can take back one character at
      // a time rather than the browser's whole typing run at once
      this.undo.push({ value: this.lastValue ?? area.value, start: this.lastStart, end: this.lastEnd });
      if (this.undo.length > 200) this.undo.shift();
      this.redo = [];
      this.lastValue = area.value;
      this.lastStart = area.selectionStart;
      this.lastEnd = area.selectionEnd;
      this.onInput();
    });
    area.addEventListener('keydown', (e) => {
      // The keys are read the way the rest of the app reads them (keyOf), from
      // the keyboard's own code while a command key is held. Reading e.key here
      // meant Ctrl+Z typed ط on an Arabic layout, so the box did nothing with it
      // and then stopped the event before the app's own undo could have it: undo
      // inside the box did not work there at all.
      const key = keyOf(e);
      if (key === 'Mod+Z' || key === 'Mod+Shift+Z') {
        e.preventDefault();
        e.stopPropagation();
        if (key === 'Mod+Shift+Z') this.redoStep();
        else this.undoStep();
        return;
      }
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        e.stopPropagation();
        // a grip drag can take Escape for itself and leave the session open
        if (this.onEscape?.()) return;
        this.finish(true);
      }
      const style = ({ 'Mod+B': 'bold', 'Mod+I': 'italic', 'Mod+U': 'underline' } as const)[key as 'Mod+B' | 'Mod+I' | 'Mod+U'];
      if (style) {
        e.preventDefault();
        this.onStyleKey?.(style);
      }
      // keep app shortcuts (tool letters, delete) from firing while typing
      e.stopPropagation();
    });
    area.addEventListener('blur', () => {
      // clicks on the properties panel or the text toolbar (font size,
      // the font list...) keep the editor open
      setTimeout(() => {
        const focused = document.activeElement;
        if (this.area === area && !focused?.closest('#inspector, .text-toolbar, .font-menu')) this.finish();
      }, 0);
    });

    this.area = area;
    view.overlay.append(area);
    this.layout();
    this.viewer.redraw([this.pageId]);
    area.focus();
    // Where the caret goes: between the two characters nearest the click, so a
    // click into a line types where he pointed rather than selecting the line
    // or jumping to its end.
    const caret = options.caretAt ? this.caretOffset(annot, options.caretAt) : null;
    if (options.selectAll) area.select();
    else if (caret !== null) area.setSelectionRange(caret, caret);
    else area.setSelectionRange(area.value.length, area.value.length);
    this.onStarted?.();
  }

  /**
   * The character offset nearest a point on the page, in the text as the box
   * holds it: the line the point falls on, then the character boundary closest
   * to it along that line.
   */
  private caretOffset(annot: Editable, at: { x: number; y: number }): number | null {
    const [lx, ly] = userToFrame(annot, at.x, at.y);
    const lines = boxLines(annot);
    if (!lines.length) return 0;
    const lineHeight = annot.size * boxLineHeight(annot);
    // the box hangs above the first line by BOX_LIFT, so a point's height inside
    // the box is its height on the page plus that lift
    const index = Math.max(0, Math.min(lines.length - 1, Math.floor((ly + annot.size * boxLift(annot)) / lineHeight)));
    let offset = 0;
    for (let i = 0; i < index; i++) offset += lines[i].length + 1;
    const line = lines[index];
    const widthOf = this.domMeasurer();
    let best = 0;
    let bestGap = Infinity;
    for (let i = 0; i <= line.length; i++) {
      const gap = Math.abs(widthOf(line.slice(0, i)) - lx);
      if (gap < bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    return offset + best;
  }

  /**
   * Measures a piece of a line the way the box will draw it, by asking the
   * browser with the box's own font: the text area is laid out with the same
   * font and size as the page's text, so its measurement is the one that
   * matches where the caret will sit.
   */
  private domMeasurer(): (text: string) => number {
    const area = this.area;
    const ruler = document.createElement('span');
    const style = area ? getComputedStyle(area) : null;
    ruler.style.position = 'absolute';
    ruler.style.visibility = 'hidden';
    ruler.style.whiteSpace = 'pre';
    ruler.style.left = '-10000px';
    if (style) {
      ruler.style.font = style.font;
      ruler.style.letterSpacing = style.letterSpacing;
    }
    document.body.append(ruler);
    return (text: string) => {
      ruler.textContent = text;
      return ruler.getBoundingClientRect().width;
    };
  }

  private undoStep() {
    const area = this.area;
    const step = this.undo.pop();
    if (!area || !step) return;
    this.redo.push({ value: area.value, start: area.selectionStart, end: area.selectionEnd });
    area.value = step.value;
    this.lastValue = area.value;
    this.lastStart = step.start;
    this.lastEnd = step.end;
    area.setSelectionRange(step.start, step.end);
    this.onInput();
  }

  private redoStep() {
    const area = this.area;
    const step = this.redo.pop();
    if (!area || !step) return;
    this.undo.push({ value: area.value, start: area.selectionStart, end: area.selectionEnd });
    area.value = step.value;
    this.lastValue = area.value;
    this.lastStart = step.start;
    this.lastEnd = step.end;
    area.setSelectionRange(step.start, step.end);
    this.onInput();
  }

  /**
   * Where the caret was when something else took the focus, so a resize with
   * the grips can hand it back afterwards: typing then lands where it left
   * off, in the word it left off in.
   */
  private caret: { start: number; end: number } | null = null;

  rememberCaret() {
    const area = this.area;
    if (area) this.caret = { start: area.selectionStart, end: area.selectionEnd };
  }

  /** Focus comes back with the caret where it was, after a grip drag. */
  refocus() {
    const area = this.area;
    if (!area) return;
    const { start, end } = this.caret ?? { start: area.value.length, end: area.value.length };
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, end);
  }

  /** Repositions and restyles the textarea (after zoom, or a style change). */
  layout() {
    const area = this.area, view = this.view, annot = this.current();
    if (!area || !view?.viewport || !annot) return;
    const doc = this.getDoc()!;
    const scale = this.viewer.scale;
    const [left, top] = this.viewer.toLocal(view, annot.x, annot.y);
    const style = { ...annot, text: area.value || ' ' };
    const { width } = measureText(style);
    // the box's own height, at its own line height, so the box never cuts off
    // the last line it holds
    const boxHeight = Math.max(1, boxLines(style).length) * annot.size * boxLineHeight(annot);
    const turn = doc.displayRotation(view.ref) - annot.angle;

    // The box is a little wider than the text so the caret has room. With
    // centred or right-aligned text that extra room would push the words
    // along, so the box is shifted back by the same amount.
    const room = annot.size * scale + 8;
    const before = annot.align === 'center' ? room / 2 : annot.align === 'right' ? room : 0;
    const pad = annot.background ? annot.size * scale * 0.18 : 0;
    // a box with a width wraps its lines there, as it will on the page
    const wraps = !!annot.wrap;
    Object.assign(area.style, {
      left: `${left}px`,
      // lifted by half the extra leading, so the first line sits exactly where
      // the page will draw it
      top: `${top - annot.size * scale * boxLift(annot)}px`,
      font: cssFont(style, annot.size * scale),
      lineHeight: String(boxLineHeight(annot)),
      color: annot.color,
      textAlign: restingAlign({ ...annot, text: area.value }),
      textDecoration: annot.underline ? 'underline' : 'none',
      backgroundColor: annot.background ?? 'transparent',
      boxShadow: pad ? `0 0 0 ${pad}px ${annot.background}` : '',
      opacity: String(annot.opacity ?? 1),
      // a box that wraps gets no slack: any extra room would let the box fit a
      // word the page cannot, and the words would jump when the box closed
      paddingRight: wraps ? '0' : '2px',
      whiteSpace: wraps ? 'pre-wrap' : 'pre',
      overflowWrap: wraps ? 'anywhere' : 'normal',
      width: wraps ? `${Math.ceil(width * scale)}px` : `${Math.ceil(width * scale) + room + 2}px`,
      height: `${Math.ceil(boxHeight * scale) + 2}px`,
      transform: `${turn ? `rotate(${turn}deg) ` : ''}translateX(${wraps ? 0 : -before}px)`,
    });
    // the browser may wrap a word sooner than the page does: never hide a line
    if (wraps && area.scrollHeight > area.clientHeight) area.style.height = `${area.scrollHeight}px`;
    this.onLayout?.();
  }

  /**
   * How far a box's words can grow before they would leave the page, measured
   * the way they grow: to the right of a left-aligned box, to the left of a
   * right-aligned one (the way an Arabic line runs), and on the narrower side
   * for a centred one, which grows both ways at once.
   */
  private roomToGrow(a: TextAnnot, width: number): number {
    const view = this.view;
    if (!view) return Infinity;
    const page = this.getDoc()!.viewBox(view.ref);
    const slack = a.size * 0.6;
    const align = a.align ?? 'left';
    if (align === 'right') return Math.max(0, roomAlong(page, a.x + width, a.y, a.angle + 180) - slack);
    if (align === 'center') {
      const left = roomAlong(page, a.x + width, a.y, a.angle + 180);
      const right = roomAlong(page, a.x, a.y, a.angle);
      return Math.max(0, Math.min(left, right) * 2 - slack);
    }
    return Math.max(0, roomAlong(page, a.x, a.y, a.angle) - slack);
  }

  private onInput() {
    const doc = this.getDoc();
    const annot = this.current();
    if (!doc || !annot || !this.area) return;
    // the canvas hides text while it's being edited, so there's nothing to
    // repaint on each keystroke; the page catches up when editing ends
    let next: Editable = { ...annot, text: this.area.value };
    // Correcting a line: words added after the last one stay on the line they
    // were typed on. A paragraph mark re-flows its whole block, so an appended
    // word that no longer fits the block's measure drops to the left margin of
    // the next line; when the only change is words added at the end of one of
    // the paragraph's lines, it keeps its own line breaks instead.
    this.keptText = null;
    if (next.type === 'replace' && this.origReplace) {
      const kept = keepAppendOnItsLine(this.origReplace, next.text);
      if (kept) {
        this.keptText = kept;
        // the breaks are kept, and the box still says how wide the block is:
        // a mark with no width is invisible to hit-testing, to the panel and
        // to crop, whatever it does about line breaks
        next = { ...next, text: kept };
      }
    }
    // the first strong letter typed decides where the box sits, until he says
    // otherwise: an Arabic box ends on the right, an English one on the left
    let chosen = false;
    if (this.followsText) {
      const edge = firstStrongAlign(next.text);
      if (edge) {
        this.followsText = false;
        if (next.align !== edge) {
          next = { ...next, align: edge };
          chosen = true;
        }
      }
    }
    // A box with no width of its own grows with the words as they are typed,
    // away from the edge the click put it on: an English box widens to the
    // right, an Arabic one to the left. Without this an Arabic box walked into
    // the page's right edge after a dozen letters and then wrapped into a
    // narrow column, which reads as the box not growing at all.
    if (next.type === 'text' && !next.wrap) next = grownFrom(annot, next);
    // typing past the edge of the page: from here on the box wraps there, on
    // the side its words grow towards
    if (next.type === 'text' && !next.wrap && this.view) {
      const width = measureText(next).width;
      const room = this.roomToGrow(next, width);
      if (width > room) {
        const wrap = Math.max(MIN_TEXT_WIDTH, room);
        // A box that grew away from its anchor has already walked past the
        // edge it was wrapping at: an Arabic box grows leftwards, so by the
        // time it wraps its left edge is off the page, and text drawn there
        // is outside the page box and gone from the file. Put it back on the
        // page before it wraps.
        const page = this.getDoc()!.viewBox(this.view.ref);
        const x = next.angle % 360 === 0 ? Math.min(Math.max(next.x, page.x), page.x + page.w - wrap) : next.x;
        next = { ...next, wrap, x };
      }
    }
    doc.updateAnnot(this.pageId, next, { quiet: annot.type === 'text' });
    // after the box itself has the new edge, so the bar reads it from the box
    if (chosen) this.onAlignChosen?.();
    this.layout();
  }

  /** Applies a style change from the options bar while editing. */
  restyle(patch: Partial<Editable>, options: { focus?: boolean } = {}) {
    const doc = this.getDoc();
    const annot = this.current();
    if (!doc || !annot) return;
    // an edge picked in the bar is his: typing later does not take it back
    if ('align' in patch) this.followsText = false;
    doc.updateAnnot(this.pageId, { ...annot, ...patch } as Editable);
    this.layout();
    if (options.focus !== false) this.area?.focus();
  }

  /** Puts the caret back in the text box (after using a menu, say). */
  focus() {
    this.area?.focus();
  }

  finish(byKey = false) {
    const area = this.area;
    if (!area) return;
    this.area = null;
    area.remove();

    const doc = this.getDoc();
    const annot = this.current();
    let kept = false;
    if (doc && annot) {
      kept = true;
      const text = this.keptText ?? area.value.replace(/\s+$/, '');
      if (annot.type === 'text' && !text.trim()) {
        // an empty new text box is just a stray click
        doc.removeAnnot(this.pageId, annot.id);
        kept = false;
      } else if (annot.type === 'replace' && text === annot.original && this.isNew && look(annot) === this.startLook) {
        // opened an existing line and changed nothing (not even bold, italic,
        // size or colour): don't touch the file
        doc.removeAnnot(this.pageId, annot.id);
        kept = false;
      } else {
        doc.updateAnnot(this.pageId, { ...annot, text });
      }
      doc.commit();
    }

    const pageId = this.pageId;
    const id = this.annotId;
    this.annotId = '';
    this.view = null;
    this.viewer.redraw([pageId]);
    const done = this.onDone;
    this.onDone = null;
    done?.();
    this.onFinished?.({ pageId, id, kept, byKey });
  }
}

/**
 * A box with no width of its own keeps the edge its words start from still and
 * grows away from it, so the words stay where they were put on the page: a
 * left-aligned box keeps its left edge, a right-aligned (Arabic) one keeps its
 * right edge, and a centred one keeps its middle.
 */
function grownFrom(before: Editable, next: Editable): Editable {
  const was = measureText({ ...before, text: before.text || ' ' }).width;
  const now = measureText({ ...next, text: next.text || ' ' }).width;
  const wider = now - was;
  if (!wider) return next;
  const align = next.align ?? 'left';
  if (align === 'right') return { ...next, x: next.x - wider };
  if (align === 'center') return { ...next, x: next.x - wider / 2 };
  return next;
}

/**
 * A paragraph mark's words with their own line breaks put back, when the only
 * change is words added after the end of one of its lines. Null for any other
 * edit, which re-flows the paragraph as before.
 *
 * The mark keeps its paragraph as one flowing string, so the lines it came
 * from are got back by wrapping that string to the block's own measure again.
 */
function keepAppendOnItsLine(mark: ReplaceAnnot, typed: string): string | null {
  const before = mark.original;
  if (!before || !typed || typed === before || !mark.wrap) return null;
  // only an insertion counts: nothing of the old text was taken away
  let head = 0;
  while (head < before.length && head < typed.length && before[head] === typed[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < typed.length - head
    && before[before.length - 1 - tail] === typed[typed.length - 1 - tail]) tail++;
  if (head + tail !== before.length) return null;
  const added = typed.slice(head, typed.length - tail);
  if (!added.trim() || /[\r\n]/.test(added)) return null;
  const lines = boxLines(mark);
  if (lines.length < 2) return null;
  // where each line ends in the flowing string the mark carries
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    // the caret may sit just after the line's last word or after the space that
    // separated it from the next line: both are the end of this line
    if (at + lines[i].length === head || at + lines[i].length + 1 === head) {
      const next = lines.slice();
      next[i] = lines[i] + added;
      return next.join('\n');
    }
    at += lines[i].length + 1;
  }
  return null;
}

/** Everything about a text box's appearance, except the words themselves. */
function look(a: Editable): string {
  return JSON.stringify([a.font, a.family, a.size, a.bold, a.italic, a.underline, a.color, a.background, a.align, a.opacity, a.x, a.y, a.angle]);
}
