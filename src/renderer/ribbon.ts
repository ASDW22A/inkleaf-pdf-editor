// SPDX-License-Identifier: GPL-3.0-or-later
// The ribbon: tabs of labelled groups along the top, like Word's, in place
// of the tool rail and the command bar. Everyone can switch between it and
// the classic layout (View › Ribbon); it's the starting layout for people
// new to Inkleaf, while those who already know the classic one keep it.
//
// The buttons carry the same data-command, data-menu and data-tool marks as
// the rest of the window, so app.ts handles their clicks as it handles any
// other button's. What this file owns is the ribbon's shape: the tabs, the
// groups, collapsing it to just the tab names (Ctrl+F1, or double-click a
// tab) and peeking at a tab while it's collapsed.

import { isRtl, msg, t } from '../shared/i18n';
import { h, icon } from './ui';
import { TIPS } from './rail';
import { commandKey, showKey, toolKey } from './shortcuts';
import type { AppCommand } from '../shared/commands';
import type { Tool } from './types';
import { logCaught } from './debug-log';

interface Button {
  label: string;
  icon: string;
  command?: string;
  menu?: string;
  tool?: string;
  /** Shortcut shown in the tooltip, e.g. "Ctrl+S". */
  key?: string;
  /** Longer explanation for the tooltip. */
  tip?: string;
  /**
   * A command Foxit PDF Editor has in this spot and InkLeaf PDF has no feature
   * for. It is drawn as a gap: the name where Foxit puts it, over a dashed
   * square, muted, and not clickable, so the row keeps Foxit's order and the
   * hole is honest instead of a button that does nothing.
   */
  gap?: boolean;
}

interface Group {
  label: string;
  /** Big buttons, icon above the label. */
  large?: Button[];
  /** Small buttons, stacked three to a column. */
  small?: Button[];
  /** One row of compact buttons, icon over a one- or two-word label, as Foxit draws its ribbon. */
  row?: Button[];
  /** Something built elsewhere (the font controls). */
  slot?: string;
}

interface Tab {
  id: string;
  label: string;
  /** The tab draws one row of compact buttons and names its groups with rules alone. */
  compact?: boolean;
  groups: Group[];
}

const TABS: Tab[] = [
  {
    id: 'home',
    label: msg('Home'),
    // Foxit's Home tab, in Foxit's order: one row of compact buttons, groups
    // divided by rules and never captioned. Where Foxit has a command InkLeaf
    // PDF has no feature for, the slot stays and shows the name as a gap.
    compact: true,
    groups: [
      {
        label: msg('File'),
        row: [
          { label: msg('Open'), icon: 'folder-open', menu: 'open', tip: msg('Open a PDF, a recent file, or make a new one.') },
          { label: msg('Save'), icon: 'save', command: 'save', key: 'Ctrl+S' },
          { label: msg('Print'), icon: 'printer', command: 'print', key: 'Ctrl+P' },
        ],
      },
      {
        label: msg('Tools'),
        row: [
          { label: msg('Pan'), icon: 'hand', tool: 'hand', key: 'H' },
          { label: msg('Select'), icon: 'mouse-pointer-2', tool: 'select', key: 'V' },
          // Foxit's Snapshot: drag a box over the page and that piece goes to
          // the clipboard as a picture
          { label: msg('Snapshot'), icon: 'camera', command: 'snapshot' },
        ],
      },
      {
        label: msg('Clipboard'),
        row: [
          { label: msg('Paste'), icon: 'clipboard-paste', command: 'paste', key: 'Ctrl+V' },
          { label: msg('Cut'), icon: 'scissors', command: 'cut', key: 'Ctrl+X' },
          { label: msg('Copy'), icon: 'copy', command: 'copy', key: 'Ctrl+C' },
          { label: msg('Duplicate'), icon: 'layers', command: 'duplicate', key: 'Ctrl+D' },
          // Foxit's Bookmark: the page you are on, where you are on it, added
          // to the file's own outline
          { label: msg('Bookmark'), icon: 'bookmark', command: 'add-bookmark' },
        ],
      },
      {
        label: msg('Zoom'),
        row: [
          { label: msg('Zoom in'), icon: 'zoom-in', command: 'zoom-in', key: 'Ctrl+=' },
          { label: msg('Zoom out'), icon: 'zoom-out', command: 'zoom-out', key: 'Ctrl+-' },
          { label: msg('Fit width'), icon: 'maximize-2', command: 'zoom-fit-width', key: 'Ctrl+1' },
          { label: msg('Fit page'), icon: 'file-text', command: 'zoom-fit-page', key: 'Ctrl+2' },
        ],
      },
      {
        label: msg('Edit'),
        row: [
          { label: msg('Edit text'), icon: 'text-cursor-input', tool: 'edit-text', key: 'E' },
          { label: msg('Edit object'), icon: 'layers', tool: 'object', key: 'G' },
        ],
      },
      {
        label: msg('Mark up'),
        row: [
          { label: msg('Add text'), icon: 'type', tool: 'text', key: 'T' },
          { label: msg('Highlight'), icon: 'highlighter', tool: 'highlight', key: 'M' },
        ],
      },
      {
        label: msg('Pages'),
        row: [
          { label: msg('Rotate left'), icon: 'rotate-ccw', command: 'rotate-left' },
          { label: msg('Rotate right'), icon: 'rotate-cw', command: 'rotate-right' },
          { label: msg('Blank page'), icon: 'file-plus-2', command: 'insert-blank' },
        ],
      },
      {
        label: msg('Sign'),
        row: [{ label: msg('Sign'), icon: 'signature', tool: 'sign' }],
      },
    ],
  },
  {
    id: 'insert',
    label: msg('Insert'),
    // Foxit has no Insert tab; these commands live in its Home and Edit tabs.
    // The shape is Foxit's: one row of compact buttons, groups divided by
    // rules, and the slots Foxit fills that InkLeaf PDF has no feature for.
    compact: true,
    groups: [
      {
        label: msg('Text'),
        row: [
          { label: msg('Add text'), icon: 'type', tool: 'text', key: 'T' },
          { label: msg('Comment'), icon: 'message-square', tool: 'note', key: 'N' },
          { label: msg('Stamp'), icon: 'stamp', tool: 'stamp', key: 'K' },
          { label: msg('Callout'), icon: 'message-square', tool: 'callout', key: 'U' },
          { label: msg('Form fields'), icon: 'text-cursor', command: 'form-builder' },
        ],
      },
      {
        label: msg('Pictures'),
        row: [
          { label: msg('Image'), icon: 'image', tool: 'image' },
          { label: msg('Signature'), icon: 'signature', tool: 'sign' },
          // Foxit's file attachments: the files the PDF itself carries
          { label: msg('Attachments'), icon: 'paperclip', command: 'attachments', tip: msg('Attach files to the PDF, and list the ones it already carries.') },
        ],
      },
      {
        label: msg('Shapes'),
        row: [
          { label: msg('Rectangle'), icon: 'square', tool: 'rect', key: 'R' },
          { label: msg('Ellipse'), icon: 'circle', tool: 'ellipse' },
          { label: msg('Line'), icon: 'minus', tool: 'line' },
          { label: msg('Arrow'), icon: 'move-up-right', tool: 'arrow' },
          { label: msg('Cloud'), icon: 'cloud', tool: 'cloud', key: 'C' },
          { label: msg('Polygon'), icon: 'pentagon', tool: 'polygon', key: 'Y' },
        ],
      },
      {
        label: msg('Pages'),
        row: [
          { label: msg('Blank page'), icon: 'file-plus-2', command: 'insert-blank' },
          { label: msg('Another PDF'), icon: 'file-plus', command: 'insert-pdf' },
          { label: msg('Scan'), icon: 'printer', command: 'insert-scan' },
        ],
      },
      {
        label: msg('Header & footer'),
        row: [
          { label: msg('Watermark'), icon: 'droplets', command: 'watermark', tip: msg('A word, a picture or a page, stamped across the pages you choose.') },
          { label: msg('Headers'), icon: 'list-ordered', command: 'decor', tip: msg('Page numbers, headers and footers.') },
          { label: msg('Background'), icon: 'paint-bucket', command: 'background', tip: msg('A colour or a picture behind the words on the pages you choose.') },
        ],
      },
    ],
  },
  {
    id: 'pages',
    label: msg('Pages'),
    // Foxit's Organize tab, in Foxit's order. Everything a page operation can
    // do lives here now, so the Organize menu that used to hold a second copy
    // is gone.
    compact: true,
    groups: [
      {
        label: msg('Insert'),
        row: [
          { label: msg('Another PDF'), icon: 'file-plus', command: 'insert-pdf' },
          { label: msg('Blank page'), icon: 'file-plus-2', command: 'insert-blank' },
          { label: msg('Scan'), icon: 'printer', command: 'insert-scan' },
        ],
      },
      {
        label: msg('Arrange'),
        row: [
          { label: msg('Delete'), icon: 'trash-2', command: 'delete-pages' },
          { label: msg('Extract'), icon: 'file-output', command: 'extract' },
          // Foxit's Reverse, Rearrange, Move, Replace, Swap and Interleaving:
          // the page order itself, and the three windows that change it
          { label: msg('Reverse'), icon: 'arrow-left-right', command: 'reverse-pages', tip: msg('Puts the pages in the opposite order.') },
          { label: msg('Rearrange'), icon: 'layout-grid', command: 'rearrange-pages', tip: msg('Drag the pages into the order you want.') },
          { label: msg('Move'), icon: 'move', command: 'move-pages', tip: msg('Moves the pages you choose to another place.') },
          { label: msg('Replace'), icon: 'replace', command: 'replace-page', tip: msg('Swap one page for a page out of another PDF.') },
          { label: msg('Swap'), icon: 'arrow-left-right', command: 'swap-pages', tip: msg('Puts two pages in each other’s places.') },
          { label: msg('Interleaving'), icon: 'layers', command: 'interleave', tip: msg('Weave two PDFs into one, a page from each.') },
        ],
      },
      {
        label: msg('Split'),
        row: [{ label: msg('Split'), icon: 'scissors', command: 'split' }],
      },
      {
        label: msg('Rotate'),
        row: [
          { label: msg('Rotate left'), icon: 'rotate-ccw', command: 'rotate-left' },
          { label: msg('Rotate right'), icon: 'rotate-cw', command: 'rotate-right' },
        ],
      },
      {
        label: msg('Crop'),
        row: [
          { label: msg('Crop'), icon: 'crop', command: 'crop' },
          { label: msg('Drag crop'), icon: 'crop', command: 'crop-drag' },
          { label: msg('Uncrop'), icon: 'maximize-2', command: 'uncrop-all' },
          // Foxit's Resize and Flatten: Flatten bakes every mark that is still
          // an annotation into the page itself (see flattenDoc in app.ts)
          { label: msg('Resize'), icon: 'scaling', command: 'resize-pages', tip: msg('Gives the pages a new size, scaling what is on them to fit.') },
          { label: msg('Flatten'), icon: 'layers', command: 'flatten' },
        ],
      },
      {
        label: msg('Scans'),
        row: [{ label: msg('Enhance'), icon: 'contrast', command: 'enhance', key: 'Ctrl+Shift+E' }],
      },
    ],
  },
  {
    id: 'review',
    label: msg('Review'),
    // Foxit's Comment tab, in Foxit's order. Foxit spreads these commands
    // across Comment and Home; the tab stays because these are commands people
    // use every day, and what is inside it now has Foxit's shape.
    compact: true,
    groups: [
      {
        label: msg('Mark up'),
        row: [
          { label: msg('Highlight'), icon: 'highlighter', tool: 'highlight', key: 'M' },
          // Foxit's underline, strikeout and squiggly text markup: a line under
          // the selected words, through them, or a wavy one under them
          { label: msg('Underline'), icon: 'underline', command: 'underline-text' },
          { label: msg('Strike'), icon: 'strikethrough', command: 'strike-text' },
          { label: msg('Squiggly'), icon: 'tilde', command: 'squiggly-text' },
        ],
      },
      {
        label: msg('Comments'),
        row: [
          { label: msg('Comment'), icon: 'message-square', tool: 'note', key: 'N' },
          { label: msg('Callout'), icon: 'message-square', tool: 'callout', key: 'U' },
          { label: msg('Stamp'), icon: 'stamp', tool: 'stamp', key: 'K' },
          { label: msg('Comments'), icon: 'message-square', command: 'show-comments' },
          { label: msg('Form fields'), icon: 'list-checks', command: 'show-fields' },
          { label: msg('Accessibility'), icon: 'accessibility', command: 'show-a11y' },
          // Foxit's Typewriter and Textbox: words typed straight onto the page,
          // and the same words inside a box drawn round them
          { label: msg('Typewriter'), icon: 'type', tool: 'typewriter' },
          { label: msg('Textbox'), icon: 'square', tool: 'textbox' },
        ],
      },
      {
        label: msg('Draw'),
        row: [
          { label: msg('Draw'), icon: 'pen-line', tool: 'pen', key: 'P' },
          { label: msg('Erase'), icon: 'eraser', tool: 'eraser', key: 'X' },
        ],
      },
      {
        label: msg('Redact'),
        row: [
          { label: msg('Redact'), icon: 'eye-off', tool: 'redact', key: 'B' },
          { label: msg('White-out'), icon: 'rectangle-horizontal', tool: 'whiteout', key: 'W' },
          { label: msg('Shading'), icon: 'paint-bucket', tool: 'shade', key: 'S' },
        ],
      },
      {
        label: msg('Compare'),
        row: [{ label: msg('Compare'), icon: 'git-compare', command: 'compare' }],
      },
      {
        label: msg('Protect'),
        row: [
          { label: msg('Password'), icon: 'shield-check', command: 'protect' },
          { label: msg('Share'), icon: 'qr-code', command: 'secure-share' },
          { label: msg('To phone'), icon: 'smartphone', command: 'link-send' },
        ],
      },
    ],
  },
  {
    id: 'convert',
    label: msg('Convert'),
    // There is no Foxit picture of this tab, so its groups are InkLeaf's own
    // and only the shape is Foxit's: one row of compact buttons, groups
    // divided by rules and never captioned. Nothing is marked as a gap here,
    // because a gap is a claim about where Foxit puts a command and there is
    // no picture to check that claim against.
    compact: true,
    groups: [
      {
        label: msg('To PDF'),
        row: [
          { label: msg('Convert to PDF'), icon: 'file-input', command: 'convert-to-pdf', tip: msg('Word, Excel, PowerPoint, pictures and more.') },
          { label: msg('Pictures'), icon: 'images', command: 'images-to-pdf' },
          { label: msg('Web page'), icon: 'globe', command: 'web-to-pdf' },
          { label: msg('Scan'), icon: 'scan-line', command: 'scan-to-pdf' },
        ],
      },
      {
        label: msg('From PDF'),
        row: [
          { label: msg('Convert PDF to…'), icon: 'file-output', command: 'convert-from-pdf', tip: msg('Word, Excel, PowerPoint, pictures and more.') },
        ],
      },
      {
        label: msg('Text'),
        row: [
          { label: msg('Recognise text'), icon: 'scan-text', command: 'ocr', tip: msg('Makes scans searchable and copyable (OCR).') },
        ],
      },
      {
        label: msg('Size'),
        row: [
          { label: msg('Compress'), icon: 'file-archive', command: 'compress' },
          { label: msg('To send'), icon: 'send', command: 'prepare-to-send', tip: msg('A copy that is safe to hand to someone else.') },
        ],
      },
      {
        label: msg('Archive'),
        row: [
          { label: msg('PDF/A'), icon: 'archive', command: 'pdf-to-pdfa' },
          { label: msg('Repair'), icon: 'wrench', command: 'repair' },
        ],
      },
    ],
  },
  {
    id: 'ai',
    label: msg('AI'),
    groups: [
      {
        label: msg('Built-in AI'),
        large: [
          { label: msg('Summarize'), icon: 'sparkles', command: 'ai-summarize' },
          { label: msg('Translate'), icon: 'languages', command: 'ai-translate' },
          { label: msg('Ask this PDF'), icon: 'message-circle-question', command: 'ai-ask' },
        ],
      },
      {
        label: msg('Settings'),
        large: [{ label: msg('AI settings'), icon: 'settings-2', command: 'ai-settings' }],
      },
    ],
  },
  {
    id: 'view',
    label: msg('View'),
    // Foxit's View tab, in Foxit's order: ref/web/home-tab.png is Foxit's View
    // tab, not its Home tab. Where Foxit has a command InkLeaf PDF has no
    // feature for, the slot stays and shows the name as a gap.
    //
    // Left out on purpose: Rotate View and Reflow (by instruction), and Night
    // Mode, AutoScroll and View Setting, which InkLeaf has under other names -
    // Enhance's Night preset, middle-click scrolling, and the Window group
    // below - so a gap there would claim the feature does not exist at all.
    // Zoom is not repeated either: Home carries all four, and this row has to
    // fit a 1280 laptop without folding its last groups away behind the ».
    compact: true,
    groups: [
      {
        label: msg('Select'),
        row: [{ label: msg('Select'), icon: 'mouse-pointer-2', tool: 'select', key: 'V' }],
      },
      {
        // Foxit puts the ruler in a group of its own beside Rotate View; the
        // rule costs about 9px of a row that has to fit 1280, and a ruler is
        // something you toggle while reading, so it sits with the reading tools
        label: msg('Reading'),
        row: [
          { label: msg('Read Mode'), icon: 'book-open', command: 'read-mode' },
          { label: msg('Reverse'), icon: 'arrow-right-left', command: 'reading-rtl' },
          { label: msg('Text Viewer'), icon: 'file-text', command: 'text-viewer' },
          { label: msg('Ruler'), icon: 'ruler', command: 'ruler' },
        ],
      },
      {
        label: msg('Page layout'),
        row: [
          { label: msg('One page'), icon: 'file-text', command: 'mode-single' },
          { label: msg('Continuous'), icon: 'rectangle-vertical', command: 'mode-continuous' },
          { label: msg('Two pages'), icon: 'columns-2', command: 'mode-spread' },
        ],
      },
      {
        label: msg('Compare'),
        row: [{ label: msg('Compare'), icon: 'git-compare', command: 'compare' }],
      },
      {
        label: msg('Word count'),
      },
      {
        label: msg('Show'),
        row: [
          { label: msg('Pages'), icon: 'panel-left', command: 'toggle-sidebar', key: 'Ctrl+B' },
          { label: msg('Properties'), icon: 'panel-right', command: 'toggle-inspector', key: 'Ctrl+I' },
        ],
      },
      {
        label: msg('Theme'),
        row: [
          { label: msg('Light mode'), icon: 'sun', command: 'theme-light' },
          { label: msg('Dark mode'), icon: 'moon', command: 'theme-dark' },
          { label: msg('System setting'), icon: 'monitor', command: 'theme-system' },
        ],
      },
      {
        label: msg('Window'),
        row: [
          { label: msg('New window'), icon: 'app-window', command: 'new-window', key: 'Ctrl+Shift+N' },
          { label: msg('Full screen'), icon: 'fullscreen', command: 'fullscreen', key: 'F11' },
          // the language and the way back to the old toolbar are both in
          // Settings, and this row is out of width at 1280
          { label: msg('Classic'), icon: 'panel-left', command: 'toggle-ribbon', tip: msg('Go back to the tool rail and toolbar InkLeaf PDF had before.') },
        ],
      },
    ],
  },
];

const TAB_KEY = 'inkleaf.ribbon-tab';
const COLLAPSED_KEY = 'inkleaf.ribbon-collapsed';
/** How long the pointer rests on a button before its card appears. */
const TIP_DELAY = 400;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    logCaught('ribbon.ts readSetting', err);
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    logCaught('ribbon.ts rememberSetting', err);
    // only a convenience: it's just not remembered
  }
};

function tooltip(b: Button): string {
  const tip = b.tip ?? (b.tool ? TIPS[b.tool]?.text : undefined);
  // the key it has now, which may be one you've chosen (see shortcuts.ts)
  const now = b.tool ? toolKey(b.tool as Tool) : b.command ? commandKey(b.command as AppCommand) : null;
  const key = now ? showKey(now) : b.tool || b.command ? null : b.key;
  const head = key ? `${t(b.label)} (${key})` : t(b.label);
  return tip ? `${head}\n${t(tip)}` : head;
}

function button(b: Button, size: 'large' | 'small' | 'compact'): HTMLElement {
  if (b.gap) {
    // a slot Foxit fills and InkLeaf PDF has nothing for: the name is in the
    // right place, the square is dashed and empty, and nothing happens on a
    // click, so it reads as a gap rather than a button that is broken
    return h('span', {
      class: 'rb-btn rb-compact rb-gap',
      'aria-disabled': 'true',
      'data-tip': `${t(b.label)}\n${t('Not in InkLeaf PDF yet')}`,
    }, h('span', { class: 'rb-gap-mark' }), h('span', { class: 'rb-label' }, t(b.label)));
  }
  const el = h('button', {
    class: `rb-btn rb-${size}`,
    type: 'button',
    // the card under the button reads this; the browser's own tooltip is not
    // used, because it arrives after its own delay and cannot be styled
    'data-tip': tooltip(b),
    'data-command': b.command,
    'data-menu': b.menu,
    'data-tool': b.tool,
    'aria-haspopup': b.menu ? 'menu' : undefined,
  }, icon(b.icon), h('span', { class: 'rb-label' }, t(b.label)), b.menu ? icon('chevron-down') : null);
  // shortcuts can change while the ribbon is up; a button the page has greyed
  // out for a reason of its own keeps that reason instead
  el.addEventListener('pointerenter', () => { if (!el.dataset.tipWhy) el.dataset.tip = tooltip(b); });
  return el;
}

export interface Ribbon {
  el: HTMLElement;
  /** Where the font controls go. */
  fontSlot: HTMLElement;
  /** The buttons that go at the end of the tab row (sidebar toggles and the like). */
  tabEnd: HTMLElement;
  setCollapsed(collapsed: boolean): void;
  collapsed(): boolean;
  /** Rebuilds the labels in the current language. */
  relabel(): void;
  /**
   * Says what is on - the reading mode, the theme, a panel that is open - by
   * marking the buttons that are in that state. The page owns the meaning of a
   * mark; the ribbon calls this after every draw, because the buttons are new
   * each time and a mark painted on the old ones is gone with them.
   */
  setPainter(paint: () => void): void;
}

/**
 * Builds the ribbon. `supported` leaves out what this device can't do;
 * `onChange` is called when the ribbon opens, closes or changes size, so
 * the page can lay itself out again.
 */
export function createRibbon(supported: (command: string) => boolean, onChange: () => void): Ribbon {
  const tabRow = h('div', { class: 'rb-tabs', role: 'tablist', 'aria-label': t('Ribbon') });
  const panel = h('div', { class: 'rb-panel', role: 'tabpanel' });
  const fontSlot = h('div', { class: 'rb-font' });
  const tabEnd = h('div', { class: 'rb-tab-end' });
  const fold = h('button', { class: 'rb-fold', type: 'button' });
  const el = h('div', { id: 'ribbon', class: 'ribbon' }, tabRow, panel);

  let current = read(TAB_KEY) ?? 'home';
  if (!TABS.some((tab) => tab.id === current)) current = 'home';
  let isCollapsed = read(COLLAPSED_KEY) === '1';
  let peeking = false;

  // At a narrow window the panel scrolls sideways, and a group used to end at the
  // window's edge with nothing to say the rest of it was there. An edge that has
  // groups behind it now fades and carries a chevron that goes to them.
  const scrollTo = (towards: 'start' | 'end') => {
    const step = Math.max(120, Math.round(panel.clientWidth * 0.6));
    // in Arabic the panel's end is its left edge, so the way to it is the other one
    const forward = (towards === 'end') === !isRtl();
    panel.scrollBy({ left: (forward ? 1 : -1) * step, behavior: 'smooth' });
  };
  const scrollStart = h('button', {
    class: 'rb-scroll rb-scroll-start', type: 'button', title: t('More'), 'aria-label': t('More'), hidden: true,
  }, icon('chevron-left'));
  const scrollEnd = h('button', {
    class: 'rb-scroll rb-scroll-end', type: 'button', title: t('More'), 'aria-label': t('More'), hidden: true,
  }, icon('chevron-right'));
  scrollStart.addEventListener('click', () => scrollTo('start'));
  scrollEnd.addEventListener('click', () => scrollTo('end'));
  el.append(scrollStart, scrollEnd);

  const scrollHints = () => {
    const max = panel.scrollWidth - panel.clientWidth;
    const at = Math.abs(panel.scrollLeft);
    const moreStart = at > 1;
    const moreEnd = max > 1 && at < max - 1;
    panel.classList.toggle('more-start', moreStart);
    panel.classList.toggle('more-end', moreEnd);
    scrollStart.hidden = !moreStart || isCollapsed || !panel.offsetParent;
    scrollEnd.hidden = !moreEnd || isCollapsed || !panel.offsetParent;
  };
  panel.addEventListener('scroll', scrollHints, { passive: true });
  window.addEventListener('resize', scrollHints);

  const keep = (b: Button) => (!b.command || supported(b.command));

  const drawPanel = () => {
    const tab = TABS.find((x) => x.id === current)!;
    panel.classList.toggle('compact', !!tab.compact);
    panel.replaceChildren(...tab.groups.map((g) => {
      const body = h('div', { class: 'rb-group-body' });
      if (g.slot === 'font') body.append(fontSlot);
      for (const b of (g.large ?? []).filter(keep)) body.append(button(b, 'large'));
      const small = (g.small ?? []).filter(keep);
      for (let i = 0; i < small.length; i += 3) {
        body.append(h('div', { class: 'rb-stack' }, ...small.slice(i, i + 3).map((b) => button(b, 'small'))));
      }
      for (const b of g.row ?? []) body.append(button(b, 'compact'));
      if (!body.childElementCount) return null;
      // a compact tab names its groups with the rule between them, as Foxit
      // does; the captions are the Word-style part of the old ribbon
      return h('section', { class: 'rb-group', 'aria-label': t(g.label) }, body,
        tab.compact ? null : h('div', { class: 'rb-group-label' }, t(g.label)));
    }).filter((g): g is HTMLElement => !!g));
    panel.setAttribute('aria-label', t(tab.label));
    requestAnimationFrame(scrollHints);
  };

  const drawTabs = () => {
    const tabs = TABS.map((tab) => {
      const b = h('button', {
        class: 'rb-tab', type: 'button', role: 'tab', 'data-tab': tab.id,
        'aria-selected': String(tab.id === current && (!isCollapsed || peeking)),
      }, t(tab.label));
      b.addEventListener('click', () => choose(tab.id));
      b.addEventListener('dblclick', () => setCollapsed(!isCollapsed));
      return b;
    });
    fold.replaceChildren(icon(isCollapsed ? 'chevron-down' : 'chevron-up'));
    fold.dataset.tip = isCollapsed ? `${t('Show the ribbon')} (Ctrl+F1)` : `${t('Collapse the ribbon')} (Ctrl+F1)`;
    fold.setAttribute('aria-label', fold.dataset.tip);
    // Foxit keeps its search box at this end of the tab row; ours is the Find
    // command in the same place, so it is one click away from every tab.
    const find = h('button', {
      class: 'rb-find', type: 'button', 'data-command': 'find',
      'data-tip': `${t('Find')} (Ctrl+F)`,
    }, icon('search'), h('span', { class: 'rb-label' }, t('Find')));
    tabEnd.replaceChildren(find);
    tabRow.replaceChildren(...tabs, h('span', { class: 'rb-spacer' }), tabEnd, fold);
  };

  let painter: (() => void) | null = null;

  const draw = () => {
    el.classList.toggle('collapsed', isCollapsed);
    el.classList.toggle('peek', isCollapsed && peeking);
    drawTabs();
    drawPanel();
    // the buttons were just made again: the marks they carried went with the
    // old ones, so they are put back from the state the app is really in
    painter?.();
    requestAnimationFrame(scrollHints);
  };

  function choose(id: string) {
    if (isCollapsed) {
      // a collapsed ribbon opens over the page for a moment, Word-style
      peeking = !(peeking && id === current);
    }
    current = id;
    write(TAB_KEY, id);
    draw();
  }

  function setCollapsed(collapsed: boolean) {
    isCollapsed = collapsed;
    peeking = false;
    write(COLLAPSED_KEY, collapsed ? '1' : '');
    draw();
    onChange();
  }

  fold.addEventListener('click', () => setCollapsed(!isCollapsed));
  // while peeking, using a button or clicking elsewhere closes the panel again
  const endPeek = () => {
    if (!peeking) return;
    peeking = false;
    draw();
  };
  panel.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.rb-btn:not([data-menu])')) setTimeout(endPeek, 0);
  });
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as HTMLElement;
    if (peeking && !target.closest('#ribbon') && !target.closest('.menu') && !target.closest('.tt-pop')) endPeek();
  });

  // --- the card under a button -------------------------------------------------
  // A button's words live in data-tip: the name and its key on the first line,
  // what the button does after it. The card waits for the pointer to settle
  // rather than flashing up, and the browser's own tooltip is kept out of the
  // way, since it cannot be styled and arrives on its own schedule.
  const tipName = h('strong', { class: 'tool-tip-name' });
  const tipKey = h('kbd', { class: 'tool-tip-key' });
  const tipText = h('p', { class: 'tool-tip-text' });
  const tipCard = h('div', { class: 'tool-tip from-above', id: 'rb-tip', role: 'tooltip', hidden: true },
    h('div', { class: 'tool-tip-head' }, tipName, tipKey), tipText);
  document.body.append(tipCard);

  let tipTimer = 0;
  let tipOn: HTMLElement | null = null;
  /** Controls that name themselves with a title, and the title taken while their card is up. */
  const lifted = new Map<HTMLElement, string>();

  const tipWords = (words: string) => {
    const [head, ...rest] = words.split('\n');
    const m = /^(.*?)\s*\(([^()]{1,24})\)$/.exec(head);
    return { name: (m ? m[1] : head).trim(), key: m ? m[2] : '', text: rest.join('\n').trim() };
  };

  function hideTip() {
    window.clearTimeout(tipTimer);
    if (!tipCard.hidden) {
      tipCard.hidden = true;
      tipOn?.removeAttribute('aria-describedby');
    }
    // the browser's own tooltip comes back with the pointer
    if (tipOn) {
      const title = lifted.get(tipOn);
      if (title !== undefined) {
        tipOn.setAttribute('title', title);
        lifted.delete(tipOn);
      }
    }
    tipOn = null;
  }

  function showTip(button: HTMLElement) {
    const words = tipWords(button.dataset.tip ?? '');
    if (!words.name) return;
    tipName.textContent = words.name;
    tipKey.textContent = words.key;
    tipKey.hidden = !words.key;
    tipText.textContent = words.text;
    tipText.hidden = !words.text;
    tipCard.hidden = false;
    tipOn = button;
    button.setAttribute('aria-describedby', 'rb-tip');

    // under the button, its start edge lined up with the button's, kept on screen
    const r = button.getBoundingClientRect();
    const w = tipCard.offsetWidth;
    const rtl = document.documentElement.dir === 'rtl';
    const x = Math.min(Math.max(8, rtl ? r.right - w : r.left), window.innerWidth - w - 8);
    const y = Math.min(r.bottom + 8, window.innerHeight - tipCard.offsetHeight - 8);
    tipCard.style.left = `${Math.round(x)}px`;
    tipCard.style.top = `${Math.round(y)}px`;
    tipCard.style.setProperty('--arrow-x', `${Math.round(Math.min(Math.max(12, r.left + r.width / 2 - x), w - 12))}px`);
  }

  /** The button or control a pointer event landed on, with its title turned into data-tip. */
  const tipTarget = (node: EventTarget | null) => {
    const el2 = (node as HTMLElement | null)?.closest<HTMLElement>('[data-tip], [title]');
    if (!el2 || !el.contains(el2)) return null;
    const title = el2.getAttribute('title');
    if (title) {
      el2.dataset.tip = title;
      el2.removeAttribute('title');
      lifted.set(el2, title);
    }
    return el2.dataset.tip ? el2 : null;
  };

  el.addEventListener('pointerover', (e) => {
    const target = tipTarget(e.target);
    if (!target || target === tipOn) return;
    hideTip();
    tipTimer = window.setTimeout(() => showTip(target), TIP_DELAY);
  });
  el.addEventListener('pointerout', (e) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tip]');
    if (!target || !el.contains(target)) return;
    const to = e.relatedTarget as Node | null;
    if (to && target.contains(to)) return;
    hideTip();
  });
  el.addEventListener('pointerdown', hideTip);
  el.addEventListener('focusin', (e) => {
    const target = tipTarget(e.target);
    if (target?.matches(':focus-visible')) showTip(target);
  });
  el.addEventListener('focusout', hideTip);
  el.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideTip();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1' && e.ctrlKey && !e.altKey && !e.metaKey && document.body.contains(el) && el.offsetParent !== null) {
      e.preventDefault();
      setCollapsed(!isCollapsed);
    } else if (e.key === 'Escape' && peeking) {
      endPeek();
    }
  });

  draw();
  return {
    el,
    fontSlot,
    tabEnd,
    setCollapsed,
    collapsed: () => isCollapsed,
    relabel: draw,
    setPainter(paint) {
      painter = paint;
      // the ribbon is already drawn by now, so the first painting is now too
      paint();
    },
  };
}
