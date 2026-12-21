// SPDX-License-Identifier: GPL-3.0-or-later
// Accessibility check: a read-only report on whether the document is
// tagged, how many images have no alt text, whether headings are in a
// sensible order, and whether any links are empty. It changes nothing and
// does not wire itself into the ribbon or menus. It is not a full PDF/UA
// audit: in a tagged document it counts Figure elements without alt text
// (a decorative image marked as an artifact is not a Figure and is not
// counted), and an empty link means a link annotation with neither a
// destination nor a non-empty address to go to.

import {
  PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef,
  PDFString, type PDFObject,
} from 'pdf-lib';
import { pageNum, t } from '../shared/i18n';

export interface A11yFinding {
  kind: 'not-tagged' | 'image-no-alt' | 'heading-order' | 'empty-link';
  /** Counting from 0, or null for a finding about the whole document. */
  pageIndex: number | null;
  message: string;
}

export interface A11yCheckOptions {
  /** The open document's bytes, as last saved or serialised by the caller. */
  bytes: Uint8Array;
  /** Where to draw the panel. Without one the findings are still read and returned. */
  container?: HTMLElement;
}

export interface A11yCheck {
  element: HTMLElement | null;
  tagged: boolean;
  imagesWithoutAlt: number;
  findings: A11yFinding[];
  close(): void;
}

function stringOf(dict: PDFDict, key: string): string {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '';
}

interface Structure {
  headings: { level: number; pageIndex: number | null }[];
  figuresWithoutAlt: (number | null)[];
}

function readStructure(doc: PDFDocument, root: PDFDict): Structure {
  const pageIndexByRef = new Map(doc.getPages().map((page, i) => [page.ref.toString(), i]));
  const roleMap = root.lookupMaybe(PDFName.of('RoleMap'), PDFDict);
  const out: Structure = { headings: [], figuresWithoutAlt: [] };
  const seen = new Set<string>();

  const walk = (node: PDFObject | undefined, inheritedPage: number | null, depth: number): void => {
    if (!node || depth > 200) return;
    if (node instanceof PDFRef) {
      if (seen.has(node.toString())) return;
      seen.add(node.toString());
      walk(doc.context.lookup(node), inheritedPage, depth);
      return;
    }
    if (node instanceof PDFArray) {
      for (let i = 0; i < node.size(); i++) walk(node.get(i), inheritedPage, depth + 1);
      return;
    }
    if (!(node instanceof PDFDict)) return; // a marked-content id: no element here
    const pg = node.get(PDFName.of('Pg'));
    const pageIndex = pg instanceof PDFRef ? pageIndexByRef.get(pg.toString()) ?? inheritedPage : inheritedPage;
    let role = node.lookupMaybe(PDFName.of('S'), PDFName)?.decodeText() ?? '';
    const mapped = role ? roleMap?.lookupMaybe(PDFName.of(role), PDFName)?.decodeText() : undefined;
    if (mapped) role = mapped;
    if (role === 'Figure' && !stringOf(node, 'Alt').trim()) out.figuresWithoutAlt.push(pageIndex);
    const heading = /^H([1-6])?$/.exec(role);
    if (heading) out.headings.push({ level: heading[1] ? Number(heading[1]) : 1, pageIndex });
    walk(node.get(PDFName.of('K')), pageIndex, depth + 1);
  };

  walk(root.get(PDFName.of('K')), null, 0);
  return out;
}

/** Image XObjects on a page, following inherited resources. */
function imagesOnPage(doc: PDFDocument, pageIndex: number): number {
  let node: PDFDict | undefined = doc.getPage(pageIndex).node;
  while (node) {
    const xobjects = node.lookupMaybe(PDFName.of('Resources'), PDFDict)
      ?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (xobjects) {
      let count = 0;
      for (const [, value] of xobjects.entries()) {
        const stream = doc.context.lookup(value);
        const dict = stream instanceof PDFDict ? stream
          : (stream as { dict?: PDFDict } | undefined)?.dict;
        if (dict?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Image') count++;
      }
      return count;
    }
    const parent = node.get(PDFName.of('Parent'));
    node = parent instanceof PDFRef ? doc.context.lookupMaybe(parent, PDFDict) : undefined;
  }
  return 0;
}

function emptyLinks(doc: PDFDocument): number[] {
  const pages: number[] = [];
  doc.getPages().forEach((page, pageIndex) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return;
    for (let i = 0; i < annots.size(); i++) {
      const dict = annots.lookupMaybe(i, PDFDict);
      if (!dict || dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() !== 'Link') continue;
      if (dict.lookup(PDFName.of('Dest'))) continue;
      const action = dict.lookupMaybe(PDFName.of('A'), PDFDict);
      const uri = action ? stringOf(action, 'URI').trim() : '';
      const goto = action?.lookup(PDFName.of('D'));
      if (!uri && !goto) pages.push(pageIndex);
    }
  });
  return pages;
}

/** Opens the accessibility check. The one entry point; nothing else here is wired up. */
export async function openA11yCheck(options: A11yCheckOptions): Promise<A11yCheck> {
  const doc = await PDFDocument.load(options.bytes, { ignoreEncryption: true, updateMetadata: false });
  const markInfo = doc.catalog.lookupMaybe(PDFName.of('MarkInfo'), PDFDict);
  const marked = markInfo?.lookup(PDFName.of('Marked')) === PDFBool.True;
  const structRoot = doc.catalog.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  const tagged = marked && !!structRoot;

  const findings: A11yFinding[] = [];
  let imagesWithoutAlt = 0;
  if (!tagged) {
    findings.push({
      kind: 'not-tagged',
      pageIndex: null,
      message: t('This document is not tagged, so screen readers have no structure to follow.'),
    });
    // With no structure there is no alt text anywhere: every image counts.
    doc.getPages().forEach((_, pageIndex) => {
      const count = imagesOnPage(doc, pageIndex);
      imagesWithoutAlt += count;
      for (let i = 0; i < count; i++) {
        findings.push({
          kind: 'image-no-alt',
          pageIndex,
          message: t('An image on page {page} has no alt text.', { page: pageNum(pageIndex + 1) }),
        });
      }
    });
  } else {
    const structure = readStructure(doc, structRoot);
    imagesWithoutAlt = structure.figuresWithoutAlt.length;
    for (const pageIndex of structure.figuresWithoutAlt) {
      findings.push({
        kind: 'image-no-alt',
        pageIndex,
        message: pageIndex === null
          ? t('An image has no alt text.')
          : t('An image on page {page} has no alt text.', { page: pageNum(pageIndex + 1) }),
      });
    }
    let previous = 0;
    for (const heading of structure.headings) {
      if (heading.level > previous + 1) {
        findings.push({
          kind: 'heading-order',
          pageIndex: heading.pageIndex,
          message: previous === 0
            ? t('The first heading is level {level}, not level 1.', { level: pageNum(heading.level) })
            : t('A level {level} heading follows a level {previous} heading, skipping a level.',
              { level: pageNum(heading.level), previous: pageNum(previous) }),
        });
      }
      previous = heading.level;
    }
  }
  for (const pageIndex of emptyLinks(doc)) {
    findings.push({
      kind: 'empty-link',
      pageIndex,
      message: t('A link on page {page} goes nowhere: it has no destination or address.',
        { page: pageNum(pageIndex + 1) }),
    });
  }
  // Whole-document findings first, then page order; discovery order within a page.
  findings.sort((a, b) => (a.pageIndex ?? -1) - (b.pageIndex ?? -1));

  let element: HTMLElement | null = null;
  if (options.container) {
    const owner = options.container.ownerDocument;
    const make = (tag: string, className: string, text?: string) => {
      const el = owner.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    element = make('section', 'a11y-check');
    element.setAttribute('aria-label', t('Accessibility check'));
    const head = make('div', 'a11y-check-head');
    head.append(make('h2', 'a11y-check-title', t('Accessibility check')));
    head.append(make('span', 'a11y-check-tagged', tagged ? t('Tagged') : t('Not tagged')));
    element.append(head);
    const summary = make('p', 'a11y-check-summary',
      t('{count, plural, one {# image has no alt text} other {# images have no alt text}}',
        { count: imagesWithoutAlt }));
    element.append(summary);

    const list = make('div', 'a11y-check-list');
    if (!findings.length) {
      list.append(make('p', 'a11y-check-empty', t('No problems found by this check.')));
    }
    for (const finding of findings) {
      const row = make('div', 'a11y-check-row');
      row.setAttribute('data-kind', finding.kind);
      if (finding.pageIndex !== null) {
        row.append(make('span', 'a11y-check-page',
          t('Page {page}', { page: pageNum(finding.pageIndex + 1) })));
      }
      const message = make('span', 'a11y-check-message', finding.message);
      message.setAttribute('dir', 'auto');
      row.append(message);
      list.append(row);
    }
    element.append(list);
    options.container.append(element);
  }

  return {
    element,
    tagged,
    imagesWithoutAlt,
    findings,
    close() {
      element?.remove();
      element = null;
    },
  };
}
