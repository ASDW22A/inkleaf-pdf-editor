// SPDX-License-Identifier: GPL-3.0-or-later
import { t, msg } from '../shared/i18n';
import { LANGUAGES } from '../shared/languages';
import { isMobile } from '../shared/platform';
import { getFamily } from './custom-fonts';
import type { EditorDoc } from './document';
import { Editor, styleGroupFor } from './editor';
import { canRepeat, repeatMark } from './repeat-mark';
import { HIGHLIGHT_COLORS, INK_COLORS, LINE_COLOUR, NOTE_COLORS, SHADE_COLORS, STAMP_COLORS, STAMPS, ToolStyles } from './styles';
import type { Annot, Box, FieldAnnot, FieldKind, FontFamily, ImageAnnot, LinkAnnot, LinkBorder, MarkupKind, TextAlign, TextAnnot, Tool } from './types';
import { linkDialog, linkSummary } from './link-dialog';
import { documentProperties } from './doc-properties';
import { namedDestinationsIn } from './link-targets';
import { clockwiseDegrees, MIN_TEXT_WIDTH, turnImage } from './geometry';
import { movedPicture } from './placement';
import { measureText } from './fonts';
import { h, icon, pickImage, toast } from './ui';
import { OBJECT_FILTERS } from './object-tool';
import type { ObjectSelection } from './object-tool';

// The properties panel on the right. It describes whatever you're about to
// do (the current tool) or have selected, and shows the document when
// there's nothing more specific to say.

interface ToolInfo {
  title: string;
  icon: string;
  hint: string;
}

const TOOLS: Record<Tool, ToolInfo> = {
  select: { title: msg('Select'), icon: 'mouse-pointer-2', hint: msg('Click a mark to select it. Double-click text to edit it.') },
  hand: { title: msg('Pan'), icon: 'hand', hint: msg('Drag to move around. You can also hold Space with any tool.') },
  'edit-text': { title: msg('Edit text'), icon: 'text-cursor-input', hint: msg('Click a line of text in the PDF to change it. The old words are removed from the file when you save.') },
  object: { title: msg('Edit object'), icon: 'layers', hint: msg('Select a native PDF object — text, an image, a shape or a shading.') },
  text: { title: msg('Add text'), icon: 'type', hint: msg('Click anywhere on a page to start typing.') },
  typewriter: { title: msg('Typewriter'), icon: 'type', hint: msg('Click anywhere on the page and type. The words stay where you put them, with nothing drawn round them.') },
  textbox: { title: msg('Textbox'), icon: 'square', hint: msg('Drag a box on the page, then type inside it. The words wrap to the box, and a line goes round it.') },
  callout: { title: msg('Callout'), icon: 'message-square', hint: msg('Click the spot the callout is about, then type. The pointer runs from the box to that spot.') },
  pen: { title: msg('Draw'), icon: 'pen-line', hint: msg('Draw freehand on the page.') },
  highlight: { title: msg('Highlight'), icon: 'highlighter', hint: msg('Drag across words to highlight them line by line, or drag a box anywhere else. To underline or strike out words, select them with the Select tool.') },
  rect: { title: msg('Shapes'), icon: 'shapes', hint: msg('Drag to draw. Hold Shift for a perfect square or circle.') },
  cloud: { title: msg('Cloud'), icon: 'cloud', hint: msg('Drag around an area to put a cloud outline round it.') },
  polygon: { title: msg('Polygon'), icon: 'pentagon', hint: msg('Click to place each corner, then click the first corner again or press Enter to close it. Escape cancels.') },
  ellipse: { title: msg('Shapes'), icon: 'shapes', hint: msg('Drag to draw. Hold Shift for a perfect square or circle.') },
  line: { title: msg('Shapes'), icon: 'shapes', hint: msg('Drag to draw. Hold Shift to snap to 45°.') },
  arrow: { title: msg('Shapes'), icon: 'shapes', hint: msg('Drag to draw. Hold Shift to snap to 45°.') },
  whiteout: { title: msg('White-out'), icon: 'rectangle-horizontal', hint: msg('Covers what’s underneath. To remove text from the file for good, use Redact.') },
  shade: { title: msg('Shading'), icon: 'paint-bucket', hint: msg('Drag a box to shade what is under it. The page shows through, so the words stay readable.') },
  redact: { title: msg('Redact'), icon: 'eye-off', hint: msg('Drag over sensitive text. It’s permanently removed from the file when you save.') },
  eraser: { title: msg('Erase'), icon: 'eraser', hint: msg('Click or drag across marks to remove them.') },
  sign: { title: msg('Sign'), icon: 'signature', hint: msg('Click on the page to place your signature. Press Esc to cancel.') },
  image: { title: msg('Image'), icon: 'image', hint: msg('Click on the page to place the image. Press Esc to cancel.') },
  note: { title: msg('Comment'), icon: 'message-square', hint: msg('Click on the page to add a sticky note. Saved as a standard PDF comment that any reader can open.') },
  stamp: { title: msg('Stamp'), icon: 'stamp', hint: msg('Pick a stamp, then click on the page to place it.') },
  field: { title: msg('Form field'), icon: 'text-cursor', hint: msg('Drag a box on the page (or just click) to add a fillable field.') },
  crop: { title: msg('Crop'), icon: 'crop', hint: msg('Drag around the part of the page to keep, and the crop window opens with that box already set.') },
  link: { title: msg('Link'), icon: 'link', hint: msg('Drag a box round words, a picture or empty space to make it open a page, a web address or an email. Click a link to change it.') },
};

const ANNOT_NAMES: Record<Annot['type'], string> = {
  ink: msg('Drawing'), line: msg('Line'), arrow: msg('Arrow'), rect: msg('Rectangle'), ellipse: msg('Ellipse'),
  cloud: msg('Cloud'), poly: msg('Polygon'), callout: msg('Callout'),
  highlight: msg('Highlight'), markup: msg('Text mark'), whiteout: msg('White-out'), redact: msg('Redaction'), text: msg('Text'),
  replace: msg('Edited text'), image: msg('Image'), note: msg('Comment'), stamp: msg('Stamp'), field: msg('Form field'),
  link: msg('Link'),
  other: msg('Mark from another app'),
};

/** Other apps' marks, by the PDF's own name for them. */
const OTHER_KINDS: Record<string, string> = {
  Ink: msg('Drawing'), Square: msg('Rectangle'), Circle: msg('Ellipse'), Line: msg('Line'), Polygon: msg('Shape'),
  PolyLine: msg('Shape'), FreeText: msg('Text'), Stamp: msg('Stamp'), Highlight: msg('Highlight'), Underline: msg('Underline'),
  StrikeOut: msg('Strike out'), Squiggly: msg('Squiggly underline'), Caret: msg('Insert mark'), FileAttachment: msg('Attached file'),
  Sound: msg('Sound'), Redact: msg('Redaction (not applied)'),
};

const MARKUP_KINDS: { label: string; value: MarkupKind; icon: string }[] = [
  { label: msg('Highlight'), value: 'highlight', icon: 'highlighter' },
  { label: msg('Underline'), value: 'underline', icon: 'underline' },
  { label: msg('Strike out'), value: 'strike', icon: 'strikethrough' },
  { label: msg('Squiggly'), value: 'squiggly', icon: 'waves' },
];

const FIELD_KINDS: { label: string; value: FieldKind }[] = [
  { label: msg('Text'), value: 'text' }, { label: msg('Paragraph'), value: 'multiline' },
  { label: msg('Checkbox'), value: 'checkbox' }, { label: msg('Dropdown'), value: 'dropdown' },
];

const SHAPES: { tool: Tool; label: string; icon: string }[] = [
  { tool: 'rect', label: msg('Rectangle'), icon: 'square' },
  { tool: 'ellipse', label: msg('Ellipse'), icon: 'circle' },
  { tool: 'line', label: msg('Line'), icon: 'minus' },
  { tool: 'arrow', label: msg('Arrow'), icon: 'move-up-right' },
  { tool: 'cloud', label: msg('Cloud'), icon: 'cloud' },
  { tool: 'polygon', label: msg('Polygon'), icon: 'pentagon' },
];

const WIDTHS = [0.5, 1, 2, 4, 8];

/** Names for the kinds of native PDF object the Edit object tool picks. */
const OBJECT_NAMES: Record<ObjectSelection['kind'], string> = {
  text: msg('Text'), image: msg('Image'), shape: msg('Shape'), shading: msg('Shading'),
};

/**
 * The page sizes a person names out loud, in millimetres. A file whose page
 * matches one of these is shown by its name, because "A4" is what someone
 * reads before printing; anything else is shown as the measurement it is.
 */
const PAGE_SIZES: { name: string; w: number; h: number }[] = [
  { name: 'A3', w: 297, h: 420 },
  { name: 'A4', w: 210, h: 297 },
  { name: 'A5', w: 148, h: 210 },
  { name: 'Letter', w: 215.9, h: 279.4 },
  { name: 'Legal', w: 215.9, h: 355.6 },
  { name: 'Tabloid', w: 279.4, h: 431.8 },
];

const PT_TO_MM = 25.4 / 72;

/** "A4 · 210 × 297 mm", or just the millimetres when the size has no name. */
function pageSizeText(widthPt: number, heightPt: number): string {
  const w = widthPt * PT_TO_MM;
  const h = heightPt * PT_TO_MM;
  const mm = (v: number) => String(Math.round(v * 10) / 10);
  const found = PAGE_SIZES.flatMap((size) => {
    const straight = Math.abs(size.w - w) <= 2 && Math.abs(size.h - h) <= 2;
    const turned = Math.abs(size.h - w) <= 2 && Math.abs(size.w - h) <= 2;
    if (straight) return [{ size, w: size.w, h: size.h }];
    if (turned) return [{ size, w: size.h, h: size.w }];
    return [];
  })[0];
  if (!found) return `${mm(w)} × ${mm(h)} mm`;
  // a named size reads as the whole millimetres it is: 595.2756 pt is 210 mm,
  // not 209.9 mm, and the tenth is the point measure showing through
  const tidy = (measured: number, canonical: number) =>
    (Math.abs(measured - canonical) <= 0.5 ? String(canonical) : mm(measured));
  return `${found.size.name} · ${tidy(w, found.w)} × ${tidy(h, found.h)} mm`;
}

/** A path or a producer name breaks after "/", "-" and at spaces, never inside a segment. */
function machineValue(value: string): Node[] {
  const out: Node[] = [];
  const parts = value.split(/([-/\s]+)/);
  parts.forEach((part, i) => {
    if (!part) return;
    out.push(document.createTextNode(part));
    if (i < parts.length - 1 && /^[-/\s]+$/.test(part)) out.push(document.createElement('wbr'));
  });
  return out;
}

function groupForTool(tool: Tool): keyof ToolStyles | null {
  switch (tool) {
    case 'pen': return 'pen';
    case 'highlight': return 'highlight';
    case 'rect':
    case 'ellipse': return 'shape';
    case 'cloud': return 'shape';
    case 'line':
    case 'arrow':
    case 'polygon': return 'line';
    case 'text':
    case 'typewriter':
    case 'textbox':
    case 'edit-text':
    case 'callout': return 'text';
    case 'whiteout': return 'whiteout';
    case 'shade': return 'whiteout';
    case 'redact': return 'redact';
    case 'note': return 'note';
    case 'stamp': return 'stamp';
    case 'field': return 'field';
    case 'eraser': return 'eraser';
    default: return null;
  }
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export class Inspector {
  constructor(
    private root: HTMLElement,
    private editor: Editor,
    private getDoc: () => EditorDoc | null,
    private run: (command: string) => void,
  ) {
    for (const event of ['toolchange', 'selectionchange', 'stylechange']) {
      editor.addEventListener(event, () => this.render());
    }
    // keep focus on the text being edited when clicking our buttons
    root.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement;
      if (this.editor.text.active && target.closest('button') && !target.closest('select, input')) e.preventDefault();
    });
    this.render();
  }

  render() {
    const editor = this.editor;
    const doc = this.getDoc();
    if (!doc) {
      this.root.replaceChildren();
      return;
    }
    const active = editor.activeAnnot();
    const tool = editor.tool;
    const parts: (HTMLElement | null)[] = [];
    // several marks at once: the panel says how many and what can be done to
    // all of them, instead of pretending to describe one of them
    if (editor.selections.length > 1 && !editor.text.active) {
      this.root.replaceChildren(...this.multiPanel(doc));
      return;
    }
    // The Edit object tool works on the page's own object. Picking one also
    // lifts it into a mark so it can be moved, but the panel stays about the
    // object: that is what the tool is for.
    const picked = tool === 'object' ? editor.objectSelection : null;

    if (active?.annot.type === 'other') {
      // made in another app: the file draws it, so it can be deleted but not restyled
      const a = active.annot;
      parts.push(this.header('pen-tool', ANNOT_NAMES.other, msg('Made in another PDF app. You can delete it; to change it, use the app it came from.'), true));
      parts.push(this.section(msg('Details'), h('dl', { class: 'facts' },
        h('dt', {}, t('Kind')), h('dd', {}, t(OTHER_KINDS[a.subtype] ?? a.subtype)),
        a.author ? h('dt', {}, t('By')) : null, a.author ? h('dd', {}, a.author) : null,
        a.contents ? h('dt', {}, t('Note')) : null, a.contents ? h('dd', {}, a.contents) : null)));
      parts.push(this.section(msg('Actions'), h('div', { class: 'insp-actions' },
        this.actionButton('trash-2', msg('Delete'), () => editor.deleteSelected(), { danger: true, hint: t('Del') }))));
      this.root.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
      return;
    }
    if (picked) {
      const info = TOOLS[tool];
      parts.push(this.header(info.icon, info.title, info.hint));
    } else if (active) {
      parts.push(this.header(active.annot.type === 'image' ? 'image' : TOOLS[toolFor(active.annot.type)].icon,
        editor.text.active ? t('Editing: {what}', { what: t(ANNOT_NAMES[active.annot.type]) }) : ANNOT_NAMES[active.annot.type],
        editor.text.active ? msg('Press Esc or click outside when you’re done.') : null));
    } else {
      const info = TOOLS[tool];
      parts.push(this.header(info.icon, info.title, info.hint));
    }

    if (!active && (tool === 'rect' || tool === 'ellipse' || tool === 'line' || tool === 'arrow')) {
      parts.push(this.section(msg('Shape'), this.shapePicker(tool)));
    }

    if (tool === 'object') {
      parts.push(this.section(msg('Show'), this.objectFilters()));
      // a box can catch several: the panel says how many and what kinds, and
      // Delete takes the lot in one step
      if (editor.objectSelections.length > 1) {
        parts.push(this.section(msg('Objects'), this.objectManyFacts(editor.objectSelections)));
        parts.push(this.section(msg('Actions'), h('div', { class: 'insp-actions' },
          this.actionButton('trash-2', msg('Delete'), () => this.editor.deleteObjects(), { danger: true, hint: t('Del') }))));
      } else if (picked) {
        parts.push(this.section(msg('Object'), this.objectFacts(picked)));
        parts.push(this.section(msg('Actions'), this.objectActions(picked)));
      }
    }

    const group = active ? styleGroupFor(active.annot.type) : groupForTool(tool);
    if (group && active?.annot.type !== 'image' && active?.annot.type !== 'link') {
      const values = active ? { ...editor.styles[group], ...(active.annot as object) } : editor.styles[group];
      parts.push(...this.controls(group, values as Record<string, unknown>));
    }

    if (active?.annot.type === 'field') parts.push(...this.fieldProperties(active.pageId, active.annot));
    if (active?.annot.type === 'link') parts.push(...this.linkProperties(active.pageId, active.annot));
    if (!active && tool === 'crop') parts.push(this.section(msg('Crop'), h('div', { class: 'insp-actions' },
      this.actionButton('maximize-2', msg('Remove crop from this page'), () => this.run('uncrop-page')),
      this.actionButton('files', msg('Remove crop from all pages'), () => this.run('uncrop-all')),
    )));
    if (active?.annot.type === 'image') parts.push(this.pictureFacts(active.annot));
    if (active?.annot.type === 'image') parts.push(this.imageAngle(active.pageId, active.annot));
    if (active?.annot.type === 'text') parts.push(this.textWidth(active.pageId, active.annot));
    if (active?.annot.type === 'text') parts.push(this.textBorder(active.pageId, active.annot));
    if (active && !editor.text.active) parts.push(this.section(msg('Actions'), this.actions(active.annot)));
    if (!active && (tool === 'select' || tool === 'hand')) parts.push(...this.documentPanel(doc));

    this.root.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
  }

  // --- building blocks --------------------------------------------------------

  private header(iconName: string, title: string, hint: string | null, showHint = false) {
    // Foxit's Format panel opens straight on the controls; the sentence that
    // explains the tool is learned once, so it lives on the header's own card
    // instead of taking three lines above them.
    // A mark another app drew is the exception: nothing else on that panel says
    // why it behaves differently, and a sentence that only appears on hover is
    // not an explanation, so that one stays in plain sight as text.
    return h('header', { class: 'insp-head' },
      h('div', { class: 'insp-title', title: hint && !showHint ? t(hint) : undefined },
        h('span', { class: 'insp-icon' }, icon(iconName)), h('h2', {}, t(title))),
      hint && showHint ? h('p', { class: 'insp-hint' }, t(hint)) : null,
    );
  }

  private section(label: string, ...content: (HTMLElement | null)[]) {
    return h('section', { class: 'insp-section' },
      h('h3', {}, t(label)),
      ...content,
    );
  }

  private apply<K extends keyof ToolStyles>(group: K, patch: Partial<ToolStyles[K]>) {
    this.editor.applyStyle(group, patch);
  }

  /** The text presets and the custom chip on one row, so no control sits alone. */
  private swatchRow(current: string) {
    const row = this.swatches(INK_COLORS, current, (color) => this.apply('text', { color }));
    row.classList.add('swatch-row');
    return row;
  }

  private swatches(colors: string[], current: string, onPick: (c: string) => void, allowCustom = true) {
    const row = h('div', { class: 'swatch-grid' });
    for (const color of colors) {
      const b = h('button', {
        class: 'swatch',
        style: `--swatch:${color}`,
        title: color,
        'aria-label': t('Colour {color}', { color }),
        'aria-pressed': String(color.toLowerCase() === current?.toLowerCase()),
      });
      b.addEventListener('click', () => onPick(color));
      row.append(b);
    }
    if (allowCustom) {
      const custom = h('input', { type: 'color', class: 'swatch swatch-custom', value: current?.startsWith('#') ? current : '#000000', title: t('Custom colour') });
      custom.addEventListener('change', () => onPick(custom.value));
      row.append(custom);
    }
    return row;
  }

  /** Segmented buttons that show each thickness as a line. */
  private widths(current: number, onPick: (w: number) => void) {
    const row = h('div', { class: 'segmented' });
    for (const w of WIDTHS) {
      const b = h('button', { class: 'seg', title: t('{w} pt', { w }), 'aria-pressed': String(Math.abs(w - current) < 0.01) },
        h('span', { class: 'width-line', style: `height:${Math.max(1, Math.min(w, 8))}px;opacity:${w < 1 ? 0.5 : 1}` }));
      b.addEventListener('click', () => onPick(w));
      row.append(b);
    }
    return row;
  }

  private segmented<T extends string | number>(options: { label: string; value: T; icon?: string }[], current: T, onPick: (v: T) => void) {
    const row = h('div', { class: 'segmented' });
    for (const o of options) {
      const b = h('button', { class: 'seg', title: t(o.label), 'aria-pressed': String(o.value === current) },
        o.icon ? icon(o.icon) : t(o.label));
      b.addEventListener('click', () => onPick(o.value));
      row.append(b);
    }
    return row;
  }

  private shapePicker(tool: Tool) {
    return this.segmented(SHAPES.map((s) => ({ label: s.label, value: s.tool, icon: s.icon })), tool, (t) => this.editor.setTool(t));
  }

  private controls(group: keyof ToolStyles, v: Record<string, unknown>): HTMLElement[] {
    switch (group) {
      case 'pen':
        return [
          this.section(msg('Colour'), this.swatches(INK_COLORS, v.color as string, (color) => this.apply('pen', { color }))),
          this.section(msg('Thickness'), this.widths(v.width as number, (width) => this.apply('pen', { width }))),
          this.section(msg('Opacity'), this.segmented(
            [{ label: '25%', value: 0.25 }, { label: '50%', value: 0.5 }, { label: '75%', value: 0.75 }, { label: '100%', value: 1 }],
            v.opacity as number, (opacity) => this.apply('pen', { opacity }))),
        ];
      case 'highlight': {
        // a mark on selected words can also be an underline or a strike-out
        const kind = v.kind as MarkupKind | undefined;
        const strength = this.section(msg('Opacity'), this.segmented(
          [{ label: msg('25%'), value: 0.25 }, { label: msg('50%'), value: 0.5 }, { label: msg('75%'), value: 0.75 }, { label: msg('100%'), value: 1 }],
          (v.opacity as number | undefined) ?? 0.5, (opacity) => this.apply('highlight', { opacity })));
        if (!kind) return [
          this.section(msg('Colour'), this.swatches(HIGHLIGHT_COLORS, v.color as string, (color) => this.apply('highlight', { color }))),
          strength,
        ];
        const lined = kind !== 'highlight';
        const recolour = (color: string) => this.editor.applyStyle('highlight', { color }, { remember: !lined });
        return [
          this.section(msg('Mark'), this.segmented(MARKUP_KINDS, kind, (next) => {
            const color = next === 'highlight' ? this.editor.styles.highlight.color : LINE_COLOUR;
            this.editor.applyStyle('highlight', { kind: next, color } as never, { remember: false });
          })),
          this.section(msg('Colour'), this.swatches(lined ? INK_COLORS.slice(0, 7) : HIGHLIGHT_COLORS, v.color as string, recolour)),
          strength,
        ];
      }
      case 'shape': {
        const fill = v.fill === null || v.fill === undefined ? 'none' : v.fill === '#ffffff' ? 'white' : 'tint';
        // a cloud is an outline: there is nothing to fill, so it doesn't offer it
        const outline = v.type === 'cloud' || this.editor.tool === 'cloud';
        return [
          this.section(msg('Outline'), this.swatches(INK_COLORS.slice(0, 7), v.color as string, (color) =>
            this.apply('shape', { color, ...(fill === 'tint' && !outline ? { fill: tint(color) } : {}) }))),
          this.section(msg('Thickness'), this.widths(v.width as number, (width) => this.apply('shape', { width }))),
          ...(outline ? [] : [this.section(msg('Fill'), this.segmented(
            [{ label: t('None'), value: 'none' }, { label: t('White'), value: 'white' }, { label: t('Tint'), value: 'tint' }],
            fill, (f) => this.apply('shape', { fill: f === 'none' ? null : f === 'white' ? '#ffffff' : tint(v.color as string) })))]),
        ];
      }
      case 'line':
        return [
          this.section(msg('Colour'), this.swatches(INK_COLORS.slice(0, 7), v.color as string, (color) => this.apply('line', { color }))),
          this.section(msg('Thickness'), this.widths(v.width as number, (width) => this.apply('line', { width }))),
        ];
      case 'text':
        return this.textControls(v);
      case 'eraser': {
        const part = v.mode === 'part';
        return [
          this.section(msg('Erase'), this.segmented(
            [{ label: t('Whole strokes'), value: 'stroke' }, { label: t('Only what I rub over'), value: 'part' }],
            v.mode as 'stroke' | 'part', (mode) => this.apply('eraser', { mode }))),
          h('p', { class: 'field-hint' }, part
            ? t('Rubs out just the bits of handwriting the eraser passes over. Other marks are left alone.')
            : t('Takes away each pen stroke you touch, or any other mark.')),
          part ? this.section(msg('Eraser size'), this.segmented(
            [{ label: t('Small'), value: 6 }, { label: t('Medium'), value: 12 }, { label: t('Large'), value: 24 }],
            v.size as number, (size) => this.apply('eraser', { size }))) : null,
        ].filter((x): x is HTMLElement => !!x);
      }
      case 'shade':
      case 'whiteout': {
        // White-out lays a solid box; Shading lays a see-through one. Both are
        // the same annotation, so the panel follows whichever tool is in hand.
        const shade = this.editor.tool === 'shade' || v.opacity !== undefined;
        // a selected box is restyled through its own pen: that is the group the
        // editor updates the annotation in. Only the next box uses the shading pen.
        const onAnnot = typeof v.type === 'string';
        const shown = !onAnnot && shade ? { ...v, ...this.editor.styles.shade } : v;
        const pick = (patch: { color?: string; opacity?: number }) =>
          (onAnnot || !shade ? this.apply('whiteout', patch) : this.apply('shade', patch));
        const pickColour = (color: string) => pick({ color });
        const pickOpacity = (opacity: number) => pick({ opacity });
        return [
          this.section(msg('Colour'), this.swatches(SHADE_COLORS, shown.color as string, pickColour)),
          this.section(msg('Opacity'), this.segmented(
            [{ label: msg('25%'), value: 0.25 }, { label: msg('50%'), value: 0.5 }, { label: msg('75%'), value: 0.75 }, { label: msg('Solid'), value: 1 }],
            (shown.opacity as number | undefined) ?? 1, pickOpacity)),
        ];
      }
      case 'redact':
        return [this.section(msg('Box colour'), this.swatches(['#000000', '#ffffff'], v.color as string, (color) => this.apply('redact', { color }), false))];
      case 'note':
        return [
          this.section(msg('Colour'), this.swatches(NOTE_COLORS, v.color as string, (color) => this.apply('note', { color }), false)),
          this.section(msg('Opacity'), this.segmented(
            [{ label: msg('25%'), value: 0.25 }, { label: msg('50%'), value: 0.5 }, { label: msg('75%'), value: 0.75 }, { label: msg('100%'), value: 1 }],
            (v.opacity as number | undefined) ?? 1, (opacity) => this.apply('note', { opacity }))),
        ];
      case 'stamp':
        return this.stampControls(v);
      case 'field':
        {
        const kinds = this.segmented(FIELD_KINDS, v.kind as FieldKind, (kind) => this.apply('field', { kind }));
        kinds.classList.add('two-rows');
        return [this.section(msg('Field type'), kinds)];
      }
      case 'link':
        // a link's border is the next step's work (link-dialog.ts); until then
        // the panel shows the destination, which is the part that matters
        return [];
    }
  }

  private stampControls(v: Record<string, unknown>): HTMLElement[] {
    const label = String(v.label ?? '');
    const chips = h('div', { class: 'chips stamp-chips' }, ...STAMPS.map((s) => {
      const b = h('button', { class: 'chip', 'aria-pressed': String(s === label) }, s);
      b.addEventListener('click', () => this.apply('stamp', { label: s }));
      return b;
    }));
    const custom = h('input', { class: 'field-input', placeholder: t('Your own words'), value: STAMPS.includes(label) ? '' : label, maxlength: '40' });
    custom.addEventListener('change', () => {
      const text = custom.value.trim().toUpperCase();
      if (text) this.apply('stamp', { label: text });
    });
    const dated = h('input', { type: 'checkbox', checked: !!v.date });
    dated.addEventListener('change', () => this.apply('stamp', { date: dated.checked }));
    return [
      this.section(msg('Stamp'), chips, custom),
      this.section(msg('Colour'), this.swatches(STAMP_COLORS, v.color as string, (color) => this.apply('stamp', { color }), false)),
      this.section(msg('Date'), h('label', { class: 'check' }, dated, t(' Add today’s date'))),
    ];
  }

  /**
   * Where a link goes, and how it looks. The destination is changed in the
   * same dialog that made it; the border is changed here, a click at a time.
   */
  private linkProperties(pageId: string, link: LinkAnnot): HTMLElement[] {
    const doc = this.getDoc();
    const pageNumber = (id: string) => {
      const index = doc ? doc.pageIndex(id) : -1;
      return index < 0 ? null : index + 1;
    };
    const where = h('p', { class: 'insp-note link-where' }, linkSummary(link.target, pageNumber));
    const change = h('button', { class: 'btn small', type: 'button' }, icon('pencil'), t('Change…'));
    change.addEventListener('click', () => void this.changeLink(pageId, link));

    const border = link.border;
    const thickness = this.segmented(
      [0, 1, 2, 4].map((w) => ({ label: w === 0 ? t('None') : t('{w} pt', { w }), value: w })),
      Math.round(border.width),
      (width) => this.editor.setLinkBorder({ width }),
    );
    const style = this.segmented(
      [{ label: msg('Solid'), value: 'solid' }, { label: msg('Dashed'), value: 'dashed' }, { label: msg('Underline'), value: 'underline' }] as { label: string; value: LinkBorder['style'] }[],
      border.style,
      (next) => this.editor.setLinkBorder({ style: next }),
    );
    const highlight = this.segmented(
      [{ label: msg('None'), value: 'none' }, { label: msg('Invert'), value: 'invert' }, { label: msg('Outline'), value: 'outline' }, { label: msg('Inset'), value: 'inset' }] as { label: string; value: LinkBorder['highlight'] }[],
      border.highlight,
      (next) => this.editor.setLinkBorder({ highlight: next }),
    );
    const note = h('p', { class: 'field-hint' }, border.width > 0
      ? t('A border shows on screen and on paper.')
      : t('No border: the link shows only while the Link tool is in hand.'));
    // a link outside the part of the page that is shown can never be clicked
    const page = doc?.page(pageId);
    const view = page ? doc!.viewBox(page) : null;
    const outside = !!view && (link.x + link.w < view.x || link.x > view.x + view.w
      || link.y + link.h < view.y || link.y > view.y + view.h);
    const cropped = outside ? h('p', { class: 'field-hint' }, t('This link sits outside the part of the page that is shown, so it can’t be clicked. Remove the crop, or move the link back into view.')) : null;
    return [
      this.section(msg('Goes to'), where, h('div', { class: 'insp-actions' }, change), cropped),
      this.section(msg('Border'), thickness, note, style, highlight,
        this.swatches(['#1a73e8', '#1a1a1a', '#d93025', '#188038'], border.color, (color) => this.editor.setLinkBorder({ color }), false)),
    ];
  }

  /** Opens Create Link again, on a link that is already there. */
  private async changeLink(pageId: string, link: LinkAnnot) {
    const doc = this.getDoc();
    if (!doc) return;
    const source = doc.sources.get(doc.mainSource);
    const named = source ? await namedDestinationsIn(source.pdf) : [];
    const here = doc.page(pageId);
    const choice = await linkDialog({
      title: t('Edit link'),
      target: link.target,
      border: link.border,
      pages: doc.pages.map((p, i) => ({ id: p.id, label: t('Page {n}', { n: i + 1 }) })),
      named,
      where: null,
      onPageId: here ? pageId : null,
    });
    if (!choice) return;
    doc.setLinkTarget(pageId, link.id, choice.target);
    if (JSON.stringify(choice.border) !== JSON.stringify(link.border)) {
      this.editor.select({ pageId, id: link.id });
      this.editor.setLinkBorder(choice.border);
    }
  }

  /** Name, choices and "required" for a form field being designed. */
  private fieldProperties(pageId: string, f: FieldAnnot): HTMLElement[] {
    const doc = this.getDoc();
    const update = (patch: Partial<FieldAnnot>) => {
      const current = doc?.annots(pageId).find((a) => a.id === f.id);
      if (!doc || current?.type !== 'field') return;
      doc.updateAnnot(pageId, { ...current, ...patch });
      doc.commit();
    };
    const name = h('input', { class: 'field-input', value: f.name, maxlength: '60', 'aria-label': t('Field name') });
    name.addEventListener('change', () => update({ name: name.value.trim() || f.name }));
    const required = h('input', { type: 'checkbox', checked: f.required });
    required.addEventListener('change', () => update({ required: required.checked }));
    const parts = [
      this.section(msg('Name'), name, h('p', { class: 'insp-note' }, t('Shown to people filling the form, and used when the answers are collected.'))),
      this.section(msg('Rules'), h('label', { class: 'check' }, required, t(' Must be filled in'))),
    ];
    if (f.kind === 'dropdown') {
      const options = h('textarea', { class: 'field-input', rows: '4', 'aria-label': t('Choices, one per line') });
      options.value = f.options.join('\n');
      options.addEventListener('change', () => update({ options: options.value.split('\n').map((o) => o.trim()).filter(Boolean) }));
      parts.splice(1, 0, this.section(msg('Choices'), options, h('p', { class: 'insp-note' }, t('One per line.'))));
    }
    return parts;
  }

  private textControls(v: Record<string, unknown>): HTMLElement[] {
    const font = h('select', { class: 'field-select', title: t('Font') },
      new Option(t('Sans serif'), 'sans'), new Option(t('Serif'), 'serif'), new Option(t('Monospace'), 'mono'));
    // a document or installed font shows up as its own entry at the top
    const custom = getFamily(v.family as string | undefined);
    if (custom) font.prepend(new Option(custom.source === 'document' ? `${custom.name} (original)` : custom.name, 'custom'));
    font.value = custom ? 'custom' : v.font as string;
    font.addEventListener('change', () => {
      if (font.value !== 'custom') this.apply('text', { font: font.value as FontFamily, family: undefined });
    });

    const size = h('input', { class: 'number', type: 'number', min: '4', max: '200', step: '0.5', value: String(v.size), title: t('Font size') });
    const setSize = (n: number) => {
      const clamped = Math.max(4, Math.min(200, Math.round(n * 2) / 2));
      size.value = String(clamped);
      this.apply('text', { size: clamped });
    };
    size.addEventListener('change', () => setSize(Number(size.value) || 12));
    const smaller = h('button', { class: 'step', title: t('Smaller') }, icon('minus'));
    smaller.addEventListener('click', () => setSize(Number(size.value) - 1));
    const larger = h('button', { class: 'step', title: t('Larger') }, icon('plus'));
    larger.addEventListener('click', () => setSize(Number(size.value) + 1));

    const toggle = (name: 'bold' | 'italic' | 'underline', title: string) => {
      const b = h('button', { class: 'seg', title, 'aria-pressed': String(!!v[name]) }, icon(name));
      b.addEventListener('click', () => this.apply('text', { [name]: !v[name] } as Partial<ToolStyles['text']>));
      return b;
    };

    // The colour control sits on the first row with the font and the size, as
    // Foxit's Format tab has it: the chip shows the colour in use and opens the
    // picker for any colour, and the presets stay under it, never behind a menu.
    const colour = h('input', {
      class: 'insp-colour', type: 'color', title: t('Colour'),
      value: /^#[0-9a-f]{6}$/i.test(String(v.color)) ? String(v.color) : '#1a1a1a',
    });
    colour.addEventListener('input', () => this.apply('text', { color: colour.value }));

    // Foxit puts the alignment on the row under the style toggles; a box with
    // no alignment of its own sits on the left
    const currentAlign = (v.align as TextAlign | undefined) ?? 'left';
    const alignButton = (value: TextAlign, title: string) => {
      const b = h('button', { class: 'seg', title, 'aria-pressed': String(currentAlign === value) }, icon(`align-${value}`));
      b.addEventListener('click', () => this.apply('text', { align: value }));
      return b;
    };

    return [
      this.section(msg('Text Style'),
        h('div', { class: 'insp-row' },
          font,
          h('div', { class: 'stepper compact' }, smaller, size, larger),
          colour),
        h('div', { class: 'insp-row' },
          h('div', { class: 'segmented compact' },
            toggle('bold', t('Bold')), toggle('italic', t('Italic')), toggle('underline', t('Underline'))),
          h('div', { class: 'segmented compact' },
            alignButton('left', t('Align left')), alignButton('center', t('Centre')),
            alignButton('right', t('Align right')), alignButton('justify', t('Justify')))),
        this.swatchRow(v.color as string)),
    ];
  }

  /**
   * How wide a text box is: as wide as its longest line (it grows as you
   * type), or a set width that the words wrap to. Dragging the box's ends
   * sets a width too.
   */
  private textWidth(pageId: string, a: TextAnnot) {
    const doc = this.getDoc();
    const update = (wrap: number | undefined) => {
      const now = doc?.annots(pageId).find((x) => x.id === a.id);
      if (!doc || now?.type !== 'text') return;
      const next: TextAnnot = { ...now, wrap };
      if (wrap === undefined) delete next.wrap;
      doc.updateAnnot(pageId, next);
      doc.commit();
    };
    const box = h('input', {
      class: 'number', type: 'number', min: String(MIN_TEXT_WIDTH), max: '2000', step: '1',
      value: a.wrap ? String(Math.round(a.wrap)) : '', placeholder: t('Auto'), title: t('Width in points'),
    });
    box.addEventListener('change', () => {
      const n = Number(box.value);
      update(box.value.trim() && n > 0 ? Math.max(MIN_TEXT_WIDTH, n) : undefined);
    });
    const fit = this.segmented(
      [{ label: t('Fit the text'), value: 'auto' }, { label: t('Wrap'), value: 'wrap' }],
      a.wrap ? 'wrap' : 'auto',
      (mode) => update(mode === 'auto' ? undefined : a.wrap ?? Math.max(MIN_TEXT_WIDTH, Math.round(measureText(a).width))),
    );
    return this.section(msg('Width'), fit, a.wrap ? h('div', { class: 'insp-row' }, box, h('span', { class: 'insp-unit' }, t('pt'))) : null);
  }

  /**
   * Whether a text mark has a line round it: the one thing that tells a Text
   * box from a Typewriter mark, so either can become the other afterwards.
   */
  private textBorder(pageId: string, a: TextAnnot) {
    const doc = this.getDoc();
    const set = (on: boolean) => {
      const now = doc?.annots(pageId).find((x) => x.id === a.id);
      if (!doc || now?.type !== 'text') return;
      doc.updateAnnot(pageId, { ...now, border: on ? { color: now.color, width: 1 } : null });
      doc.commit();
    };
    const fit = this.segmented(
      [{ label: t('None'), value: 'none' }, { label: t('Box'), value: 'box' }],
      a.border ? 'box' : 'none',
      (mode) => set(mode === 'box'),
    );
    return this.section(msg('Border'), fit);
  }

  /** All / Text / Images / Shapes / Shading: what the Edit object tool can pick. */
  private objectFilters() {
    const row = h('div', { class: 'chips' });
    for (const f of OBJECT_FILTERS) {
      const b = h('button', { class: 'chip', 'aria-pressed': String(this.editor.objectFilter === f.value) }, t(f.label));
      b.addEventListener('click', () => this.editor.setObjectFilter(f.value));
      row.append(b);
    }
    return row;
  }

  /** Read-only facts about the picked native object. */
  /**
   * Where the picked picture is on the page now. A picture the file drew that
   * has been moved or resized is drawn where its mark puts it, so the panel
   * reads the mark: the file's own numbers stop being what the person is
   * looking at the moment the picture is dragged.
   */
  private livePictureBox(sel: ObjectSelection): Box | null {
    if (sel.kind !== 'image' || sel.unavailable) return null;
    const at = this.editor.selectedAnnot();
    if (!at || at.type !== 'image' || !at.native) return null;
    // the mark has to be the one this object became, not another picture
    const n = at.native;
    if (Math.abs(n.x - sel.box.x) > 0.5 || Math.abs(n.y - sel.box.y) > 0.5
      || Math.abs(n.w - sel.box.w) > 0.5 || Math.abs(n.h - sel.box.h) > 0.5) return null;
    return movedPicture(at) ? { x: at.x, y: at.y, w: at.w, h: at.h } : null;
  }

  /** What a box caught: how many objects, and how many of each kind. */
  private objectManyFacts(list: readonly ObjectSelection[]) {
    const counts = new Map<string, number>();
    for (const s of list) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
    // one row per kind: the panel is narrow, and "15 x Text" cut off at the
    // edge told nobody anything
    const rows = [...counts.entries()].flatMap(([kind, n]) => [
      h('dt', {}, t(OBJECT_NAMES[kind as keyof typeof OBJECT_NAMES])),
      h('dd', {}, String(n)),
    ]);
    return h('dl', { class: 'facts' },
      h('dt', {}, t('Picked')), h('dd', {}, String(list.length)),
      ...rows);
  }

  private objectFacts(sel: ObjectSelection) {
    // an untouched picture reads exactly as it always has: the two agree
    const live = this.livePictureBox(sel);
    const b = live ?? sel.box;
    const round = (n: number) => Math.round(n * 10) / 10;
    const kind = t(OBJECT_NAMES[sel.kind]);
    // a picked picture is also a mark of ours, so its pixels and format are
    // known; a shape or shading has nothing of its own to say
    const lift = sel.kind === 'image' ? this.editor.selectedAnnot() : null;
    const asset = lift?.type === 'image' ? this.getDoc()?.assets.get(lift.asset) : null;
    const format = asset ? /^data:image\/([a-z0-9.+-]+)/i.exec(asset.dataUrl)?.[1]?.toUpperCase() ?? null : null;
    // the page's own operators carry the picture's pixel size, so it is known
    // before the picture has ever been moved
    const px = sel.image?.widthPx && sel.image?.heightPx ? { w: sel.image.widthPx, h: sel.image.heightPx } : asset ? { w: asset.width, h: asset.height } : null;
    const dpi = px && b.w > 0 ? Math.round(px.w / (b.w / 72)) : null;
    return h('dl', { class: 'facts' },
      h('dt', {}, t('Type')), h('dd', {}, kind),
      px ? h('dt', {}, t('Pixels')) : null,
      px ? h('dd', {}, `${px.w} × ${px.h} px`) : null,
      format ? h('dt', {}, t('Format')) : null,
      format ? h('dd', {}, format) : null,
      h('dt', {}, t('Position')), h('dd', {}, `${round(b.x)}, ${round(b.y)} pt`),
      h('dt', {}, t('Size')), h('dd', {}, `${round(b.w)} × ${round(b.h)} pt`),
      dpi ? h('dt', {}, t('Resolution')) : null,
      dpi ? h('dd', {}, `${dpi} dpi`) : null,
      sel.unavailable ? h('dt', {}, t('Note')) : null,
      sel.unavailable ? h('dd', { class: 'facts-note' }, t('This object is inside a form or pattern, so it can be seen but not changed.')) : null,
      live ? h('dt', {}, t('Note')) : null,
      live ? h('dd', { class: 'facts-note' }, t('Where the picture is on the page now; the file keeps its own place until you save.')) : null,
      sel.kind === 'image' && !sel.unavailable ? h('dt', {}, t('Note')) : null,
      sel.kind === 'image' && !sel.unavailable
        ? h('dd', { class: 'facts-note' }, t('Replacing removes it and anything under it.'))
        : null,
      // a shape is a drawing, not words or a picture: it goes out of the file
      // as its own path, and a move writes that same path translated, so both
      // are offered. A shading is a fill, not a path, so it can be taken out
      // but not carried anywhere - say so rather than offering a drag that
      // does nothing.
      (sel.kind === 'shape' || sel.kind === 'shading') && !sel.unavailable ? h('dt', {}, t('Note')) : null,
      sel.kind === 'shape' && !sel.unavailable
        ? h('dd', { class: 'facts-note' }, t('This is a drawing rather than words or a picture: it can be picked, moved and deleted.'))
        : null,
      sel.kind === 'shading' && !sel.unavailable
        ? h('dd', { class: 'facts-note' }, t('This is a fill rather than words or a picture, so it can be picked and deleted but not moved.'))
        : null);
  }

  private objectActions(sel: ObjectSelection) {
    const actions = h('div', { class: 'insp-actions' });
    if (sel.kind === 'text') actions.append(this.actionButton('text-cursor-input', msg('Edit text'), () => this.editor.editObjectText()));
    if (sel.kind === 'image' && !sel.unavailable) actions.append(this.actionButton('image', msg('Replace image'), () => this.pickReplacementImage()));
    actions.append(this.actionButton('trash-2', msg('Delete'), () => this.editor.deleteObject(), { danger: true, hint: t('Del') }));
    return actions;
  }

  /** Asks for a picture, then swaps it in for the picked image. */
  private pickReplacementImage() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      const doc = this.getDoc();
      if (!file || !doc) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '');
        if (!dataUrl) return;
        void doc.addAsset(dataUrl).then((asset) => this.editor.replaceObjectImage(asset.id));
      };
      reader.readAsDataURL(file);
    });
    input.click();
  }

  private actionButton(iconName: string, label: string, fn: () => void, options: { danger?: boolean; hint?: string } = {}) {
    const b = h('button', { class: `insp-action${options.danger ? ' danger' : ''}` },
      icon(iconName),
      h('span', {}, t(label)),
      options.hint ? h('kbd', {}, options.hint) : null,
    );
    b.addEventListener('click', fn);
    return b;
  }

  /**
   * Turning a picture to any angle: a slider to drag and a box to type in.
   * Shown clockwise, the way people describe turning something; PDF counts
   * the other way round.
   */
  /**
   * What a placed picture is, and where it sits: the pixels it holds, the
   * format, its place and size on the page, and how many dots per inch that
   * works out to. The cut-picture fix lifted a picture into its own layer, so
   * the panel says where that layer is rather than only how it is styled.
   */
  private pictureFacts(a: ImageAnnot) {
    const asset = this.getDoc()?.assets.get(a.asset);
    const round = (n: number) => Math.round(n * 10) / 10;
    const format = asset ? /^data:image\/([a-z0-9.+-]+)/i.exec(asset.dataUrl)?.[1]?.toUpperCase() ?? null : null;
    const dpi = asset && a.w > 0 ? Math.round(asset.width / (a.w / 72)) : null;
    return this.section(msg('Picture'), h('dl', { class: 'facts' },
      asset ? h('dt', {}, t('Pixels')) : null,
      asset ? h('dd', {}, `${asset.width} × ${asset.height} px`) : null,
      format ? h('dt', {}, t('Format')) : null,
      format ? h('dd', {}, format) : null,
      h('dt', {}, t('Position')), h('dd', {}, `${round(a.x)}, ${round(a.y)} pt`),
      h('dt', {}, t('Size')), h('dd', {}, `${round(a.w)} × ${round(a.h)} pt`),
      dpi ? h('dt', {}, t('Resolution')) : null,
      dpi ? h('dd', {}, `${dpi} dpi`) : null,
    ));
  }

  private imageAngle(pageId: string, a: ImageAnnot) {
    const doc = this.getDoc();
    const start = String(Math.round(clockwiseDegrees(a.angle)));
    const slider = h('input', { class: 'insp-range', type: 'range', min: '-180', max: '180', step: '1', value: start, 'aria-label': t('Angle') });
    const box = h('input', { class: 'number', type: 'number', min: '-180', max: '180', step: '1', value: start, title: t('Angle in degrees, clockwise') });
    const turn = (degrees: number, done: boolean) => {
      const now = doc?.annots(pageId).find((x) => x.id === a.id);
      if (!doc || now?.type !== 'image') return;
      doc.updateAnnot(pageId, turnImage(now, -degrees));
      if (done) doc.commit();
    };
    slider.addEventListener('input', () => {
      box.value = slider.value;
      turn(Number(slider.value), false);
    });
    slider.addEventListener('change', () => turn(Number(slider.value), true));
    box.addEventListener('change', () => {
      const d = Math.max(-180, Math.min(180, Math.round(Number(box.value) || 0)));
      box.value = slider.value = String(d);
      turn(d, true);
    });
    const straight = h('button', { class: 'step', title: t('Straighten') }, icon('rotate-ccw'));
    straight.addEventListener('click', () => {
      box.value = slider.value = '0';
      turn(0, true);
    });
    return this.section(msg('Angle'), slider, h('div', { class: 'insp-row' }, box, h('span', { class: 'insp-note' }, '°'), straight));
  }

  private actions(a: Annot) {
    const editor = this.editor;
    const doc = this.getDoc();
    const list = h('div', { class: 'insp-actions' });
    if (a.type === 'text' || a.type === 'replace' || a.type === 'callout') {
      list.append(this.actionButton('pencil', msg('Edit text'), () => editor.editSelectedText(), { hint: t('Dbl-click') }));
    }
    if (a.type === 'image') {
      list.append(this.actionButton('image-up', msg('Replace picture…'), () => {
        if (!editor.selection) return;
        void pickImage().then((dataUrl) => {
          if (dataUrl) void editor.replaceSelectedImage(dataUrl);
        });
      }));
      list.append(this.actionButton('rotate-cw', msg('Rotate 90°'), () => {
        if (!doc || !editor.selection) return;
        // turn clockwise on screen, keeping the image centred in place
        doc.updateAnnot(editor.selection.pageId, turnImage(a, a.angle - 90));
        doc.commit();
      }));
    }
    list.append(
      this.actionButton('layers', msg('Bring to front'), () => {
        if (!doc || !editor.selection) return;
        doc.bringToFront(editor.selection.pageId, a.id);
        doc.commit();
      }),
      this.actionButton('copy', msg('Duplicate'), () => editor.duplicateSelected(), { hint: isMobile() ? undefined : t('Ctrl+D') }),
    );
    // one mark, on every page: a white-out over a header band, a stamp, a logo
    if (doc && doc.pages.length > 1 && canRepeat(a)) {
      list.append(this.actionButton('files', msg('Put on other pages…'), () => {
        const at = editor.selection;
        if (!at) return;
        void repeatMark(doc, at.pageId, a).then((n) => {
          if (n) toast(t('{count, plural, one {Put on # more page.} other {Put on # more pages.}}', { count: n }), 'success');
        });
      }));
    }
    list.append(
      this.actionButton('trash-2', msg('Delete'), () => editor.deleteSelected(), { danger: true, hint: t('Del') }),
    );
    return list;
  }

  /**
   * Several marks at once. It says how many and what kind, offers the actions
   * that work on all of them, and says plainly when a change cannot go to all
   * of them rather than showing one mark's settings as if they were shared.
   */
  private multiPanel(doc: EditorDoc): HTMLElement[] {
    const editor = this.editor;
    const chosen = editor.selections;
    const marks = chosen
      .map((s) => ({ pageId: s.pageId, annot: doc.annots(s.pageId).find((a) => a.id === s.id) }))
      .filter((m): m is { pageId: string; annot: Annot } => !!m.annot);
    const kinds = [...new Set(marks.map((m) => t(ANNOT_NAMES[m.annot.type])))];
    const parts: HTMLElement[] = [
      this.header('layers', t('{count} marks selected', { count: chosen.length }),
        msg('They move, delete and duplicate together. Pick one of them to see its own settings.')),
      this.section(msg('Selected'), h('dl', { class: 'facts' },
        h('dt', {}, t('Marks')), h('dd', {}, String(chosen.length)),
        h('dt', {}, t('Kinds')), h('dd', {}, kinds.join(', ')))),
    ];

    // lining the group up: the selection's own box is the reference, so the
    // outermost marks stay put. Two marks have nowhere to spread out to, so
    // the two spreading buttons only appear for three or more.
    const align: [string, string, () => void][] = [
      ['align-start-vertical', msg('Align left'), () => editor.alignSelected('left')],
      ['align-center-vertical', msg('Align centre'), () => editor.alignSelected('centre')],
      ['align-end-vertical', msg('Align right'), () => editor.alignSelected('right')],
      ['align-start-horizontal', msg('Align top'), () => editor.alignSelected('top')],
      ['align-center-horizontal', msg('Align middle'), () => editor.alignSelected('middle')],
      ['align-end-horizontal', msg('Align bottom'), () => editor.alignSelected('bottom')],
    ];
    if (marks.length > 2) {
      align.push(
        ['align-horizontal-distribute-center', msg('Distribute across'), () => editor.distributeSelected('across')],
        ['align-vertical-distribute-center', msg('Distribute down'), () => editor.distributeSelected('down')],
      );
    }
    parts.push(this.section(msg('Alignment'), h('div', { class: 'align-row' },
      ...align.map(([iconName, label, run]) => {
        const b = h('button', { class: 'align-btn', title: label, 'aria-label': label }, icon(iconName));
        b.addEventListener('click', () => {
          run();
          this.render();
        });
        return b;
      }))));

    // a colour goes to every selected mark, or the section says why it cannot
    const withColour = marks.filter((m) => 'color' in m.annot);
    if (withColour.length === marks.length) {
      const current = (marks[0].annot as { color?: string }).color ?? '';
      parts.push(this.section(msg('Colour'), this.swatches(INK_COLORS, current, (color) => {
        for (const m of marks) doc.updateAnnot(m.pageId, { ...m.annot, color } as Annot);
        doc.commit();
        this.render();
      })));
    } else {
      parts.push(this.section(msg('Colour'), h('p', { class: 'hint' },
        msg('Only some of these marks take a colour, so there is nothing here that would change all of them.'))));
    }

    parts.push(this.section(msg('Actions'), h('div', { class: 'insp-actions' },
      this.actionButton('copy', msg('Duplicate'), () => editor.duplicateSelected(), { hint: isMobile() ? undefined : t('Ctrl+D') }),
      this.actionButton('trash-2', msg('Delete'), () => editor.deleteSelected(), { danger: true, hint: t('Del') }),
    )));
    return parts;
  }

  /**
   * The size of the page, not of the file. A document whose pages differ has no
   * single size, so it says so and keeps the sizes it does have in the tooltip
   * rather than naming one page's as if it were the document's.
   */
  private pageSizeFact(doc: EditorDoc): HTMLElement {
    const sizes = new Map<string, string>();
    for (const page of doc.pages) {
      const info = doc.info(page);
      const text = pageSizeText(info.width, info.height);
      sizes.set(text, text);
    }
    const all = [...sizes.keys()];
    if (!all.length) return h('dd', { class: 'facts-wrap machine' }, '—');
    if (all.length === 1) return h('dd', { class: 'facts-wrap machine' }, all[0]);
    return h('dd', { class: 'facts-wrap machine', title: all.join(', ') }, t('Mixed'));
  }

  private documentPanel(doc: EditorDoc): HTMLElement[] {
    const main = doc.sources.get(doc.mainSource);
    // A path is machine text: left to right whatever the window's language is,
    // left-aligned in both, and broken after a separator rather than inside a
    // segment - "/tmp/inkleaf-pdf-" over "editor/..." reads as two paths.
    const machine = (value: string) => h('dd', { class: 'facts-wrap machine' }, ...machineValue(value));
    const row = (label: string, value: string) => [h('dt', {}, label), h('dd', { title: value }, value)];
    // a document fact is only a fact if it can be read: the path wraps rather
    // than ending in an ellipsis with no way to see the rest of it
    const facts: HTMLElement[] = [
      ...row(t('Pages'), String(doc.pages.length)),
      h('dt', {}, t('Page size')),
      this.pageSizeFact(doc),
      h('dt', {}, t('PDF Version')),
      versionFact(doc),
      ...row(t('Size'), main ? formatBytes(main.bytes.length) : '—'),
      h('dt', {}, t('Location')),
      doc.path ? machine(doc.path) : h('dd', {}, t('Not saved yet')),
    ];
    // the version is read from the file, so it fills in a moment after the row
    function versionFact(doc: EditorDoc): HTMLElement {
      const dd = h('dd', { class: 'machine' }, '—');
      void doc.pdfVersion().then((version) => { dd.textContent = version ?? t('Not stated'); });
      return dd;
    }

    // a producer name is as long as it likes: it breaks like the path, for the same reason
    const producer = h('dd', { class: 'facts-wrap machine' }, '—');
    void doc.producerName().then((name) => {
      producer.replaceChildren(...(name ? machineValue(name) : [document.createTextNode(t('Not stated'))]));
    });
    facts.push(h('dt', {}, t('Producer')), producer);
    // The file's own properties, read from it and written back on save. They
    // are shown here because this is where the document describes itself; the
    // window that changes them is the button under the list, since a box in a
    // facts list would save on every keystroke.
    const property = (label: string, value: string | null) => [
      h('dt', {}, label),
      // dir=auto so an Arabic title reads from the right and wraps there
      h('dd', { class: 'facts-wrap', dir: 'auto', title: value ?? '' }, value ?? t('Not stated')),
    ];
    facts.push(
      ...property(t('Title'), doc.documentInfo.title),
      ...property(t('Author'), doc.documentInfo.author),
      ...property(t('Subject'), doc.documentInfo.subject),
      ...property(t('Keywords'), doc.documentInfo.keywords),
    );
    // The document's language, set here because this is where the file's own
    // properties are shown. It goes into the file's catalog when it is saved,
    // and it is undone like any other change.
    const lang = h('select', { class: 'field-input doc-lang', 'aria-label': t('Language') },
      new Option(t('Not stated'), ''),
      ...LANGUAGES.map((one) => new Option(`${one.name} (${one.code})`, one.code))) as HTMLSelectElement;
    lang.value = doc.lang ?? '';
    lang.addEventListener('change', () => doc.setLang(lang.value || null));
    facts.push(h('dt', {}, t('Language')), h('dd', {}, lang));
    facts.push(h('dt', {}, t('Encryption')), h('dd', {}, doc.wasProtected || doc.protection ? t('Protected') : t('Not protected')));
    if (doc.dirty) facts.push(...row(t('Changes'), t('Not saved')));

    const edit = h('button', { class: 'btn small doc-props-open', type: 'button' }, icon('pencil'), t('Document properties…'));
    edit.addEventListener('click', () => void documentProperties(doc));

    return [
      this.section(msg('Document'),
        h('p', { class: 'doc-name', title: doc.name }, doc.name),
        h('dl', { class: 'facts' }, ...facts),
        edit,
      ),
    ];
  }
}

function toolFor(type: Annot['type']): Tool {
  switch (type) {
    case 'ink': return 'pen';
    case 'replace': return 'edit-text';
    case 'text': return 'text';
    case 'callout': return 'callout';
    case 'highlight':
    case 'markup': return 'highlight';
    case 'whiteout': return 'whiteout';
    case 'redact': return 'redact';
    case 'image': return 'image';
    case 'line': return 'line';
    case 'arrow': return 'arrow';
    case 'ellipse': return 'ellipse';
    case 'cloud': return 'cloud';
    case 'poly': return 'polygon';
    case 'note': return 'note';
    case 'stamp': return 'stamp';
    case 'field': return 'field';
    default: return 'rect';
  }
}

/** A pale version of a colour, for shape fills. */
function tint(hex: string): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * 0.82);
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}
