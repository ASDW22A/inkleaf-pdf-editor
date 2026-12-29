// SPDX-License-Identifier: GPL-3.0-or-later
// The Link tool, driven the way a person drives it: pick the tool, drag a box,
// answer Create Link, save, then read the saved file back with pypdf.
//
//   xvfb-run -a node tests/link-ui.mjs      (or npm run test:linkui)
//
// Screenshots go to $INKLEAF_SHOTS when it is set.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'tests', 'fixtures');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-link-ui-'));
const shots = process.env.INKLEAF_SHOTS;

let failures = 0;
function check(label, ok, extra = '') {
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${!ok && extra ? `\n        ${extra}` : ''}`);
  if (!ok) failures++;
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, ...(file ? [file] : [])],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  // the classic rail, which is where the Link button is drawn
  await win.evaluate(() => {
    if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon');
  });
  return { app, win, errors };
}

async function settled(win) {
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 20000 });
  await win.waitForTimeout(500);
}

/** Where a point in page user space is on screen, scrolled into the middle. */
async function at(win, index, x, y) {
  return win.evaluate(([index, x, y]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[index].id);
    const box = viewer.container.getBoundingClientRect();
    const [lx, ly] = viewer.toLocal(view, x, y);
    let r = view.el.getBoundingClientRect();
    viewer.container.scrollTop += r.top + ly - (box.top + box.height / 2);
    r = view.el.getBoundingClientRect();
    return { x: r.left + lx, y: r.top + ly };
  }, [index, x, y]);
}

async function drag(win, from, to) {
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await win.mouse.move(to.x, to.y, { steps: 12 });
  await win.mouse.up();
}

const links = (win) => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return doc.pages.flatMap((p) => doc.annots(p.id).filter((a) => a.type === 'link').map((a) => ({ pageId: p.id, ...a })));
});

async function save(win, file) {
  const data = await win.evaluate(async () => {
    const { exportPdf, getDoc } = window.__inkleaf;
    const { bytes, warnings } = await exportPdf(getDoc());
    return { data: Array.from(bytes), warnings };
  });
  fs.writeFileSync(file, Buffer.from(data.data));
  return data.warnings;
}

const pdfFacts = (file) => JSON.parse(execFileSync('python3', ['-c', `
import json, sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
out = []
for i, p in enumerate(r.pages):
    for a in (p.get('/Annots') or []):
        d = a.get_object()
        if str(d.get('/Subtype')) != '/Link':
            continue
        action = d.get('/A')
        action = action.get_object() if action else None
        out.append({
            'page': i + 1,
            'rect': [round(float(v), 2) for v in d.get('/Rect')],
            'uri': str(action.get('/URI')) if action and action.get('/S') == '/URI' else None,
            'action': str(action.get('/S')) if action else None,
            'dest': 'name' if isinstance(d.get('/Dest'), str) else ('page' if d.get('/Dest') is not None else None),
            'ap': bool(d.get('/AP')),
            'print': int(d.get('/F') or 0) & 4 == 4,
            'nm': str(d.get('/NM')) if d.get('/NM') else None,
            'ours': bool(d.get('/InkLeafLink')),
        })
print(json.dumps({'pages': len(r.pages), 'links': out}))
`, file]).toString());

// --- 1. draw a box, answer the dialog, save, read it back ---------------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'paragraph.pdf'));
  await settled(win);
  const before = (await links(win)).length;

  await win.evaluate(() => window.__inkleaf.run('link'));
  check('the Link tool is in hand', (await win.evaluate(() => window.__inkleaf.editor.tool)) === 'link');

  const from = await at(win, 0, 72, 700);
  const to = await at(win, 0, 260, 722);
  await drag(win, from, to);

  await win.waitForSelector('.link-dialog', { timeout: 5000 });
  check('the Create Link dialog opens on the box', await win.isVisible('.link-dialog'));
  check('nothing is added to the page until it is answered', (await links(win)).length === before);
  if (shots) await win.screenshot({ path: path.join(shots, 'link-dialog-destination.png') });

  // the appearance tab, for the screenshot and for the border it sets
  await win.click('.link-tabs .seg:nth-child(2)');
  await win.fill('.link-thickness', '1');
  if (shots) await win.screenshot({ path: path.join(shots, 'link-dialog-appearance.png') });
  await win.click('.link-tabs .seg:nth-child(1)');

  await win.fill('.link-dialog input[aria-label="Web address"]', 'example.com/invoice-42');
  await win.click('.modal-actions .btn-primary');
  await win.waitForSelector('.modal', { state: 'detached', timeout: 5000 });

  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 5000 });

  const made = (await links(win))[0];
  check('the link is on the page', !!made);
  check('a bare host became an https address', made?.target.kind === 'url' && made.target.url === 'https://example.com/invoice-42', JSON.stringify(made?.target));
  check('the border it was given is kept', made?.border.width === 1, JSON.stringify(made?.border));
  check('it is selected, ready to be changed', (await win.evaluate(() => window.__inkleaf.editor.selection?.id)) === made?.id);
  if (shots) await win.screenshot({ path: path.join(shots, 'link-drawn.png') });

  const file = path.join(out, 'link-created.pdf');
  const warnings = await save(win, file);
  check('saved without warnings', warnings.length === 0, warnings.join('; '));
  const facts = pdfFacts(file);
  const saved = facts.links[0];
  check('the saved file has one link', facts.links.length === 1, JSON.stringify(facts.links));
  check('it is a URI action with the address', saved?.action === '/URI' && saved?.uri === 'https://example.com/invoice-42', JSON.stringify(saved));
  check('it carries the border as an appearance stream', saved?.ap === true);
  check('it is set to print', saved?.print === true);
  check('it says it is ours', saved?.ours === true && /^InkLeaf link_/.test(saved?.nm ?? ''));

  // the panel says where it goes, and its border can be changed from there
  check('the panel says where the link goes', (await win.textContent('.link-where'))?.includes('example.com/invoice-42'));
  await win.click('.insp-section .segmented .seg:nth-child(3)');
  check('the border can be changed from the panel', (await links(win))[0]?.border.width === 2, JSON.stringify((await links(win))[0]?.border));

  // undo and redo, the way he would
  await win.keyboard.press('Control+z');
  await win.keyboard.press('Control+z');
  check('undo takes the link away', (await links(win)).length === before);
  await win.keyboard.press('Control+y');
  await win.keyboard.press('Control+y');
  check('redo brings it back', (await links(win)).length === before + 1);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 2. a link that came with the file ---------------------------------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'linked.pdf'));
  await settled(win);

  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 8000 });

  const found = await links(win);
  check('the file’s own link was picked up', found.length === 1, `${found.length} links`);
  check('it points at a page of this document', found[0]?.target.kind === 'page' && !!found[0].target.pageId, JSON.stringify(found[0]?.target));
  check('the page it points at is the last one', found[0]?.target.pageId === (await win.evaluate(() => window.__inkleaf.getDoc().pages.at(-1).id)));

  // with the Link tool in hand every link box is tinted, so it can be found
  await win.evaluate(() => window.__inkleaf.run('link'));
  await win.waitForTimeout(400);
  if (shots) await win.screenshot({ path: path.join(shots, 'link-from-file.png') });

  // saving it untouched must not double it
  const file = path.join(out, 'link-adopted.pdf');
  const warnings = await save(win, file);
  check('saved without warnings', warnings.length === 0, warnings.join('; '));
  const facts = pdfFacts(file);
  check('the file still has one link, not two', facts.links.length === 1, JSON.stringify(facts.links));
  check('and it is still the file’s own, not rewritten as ours', facts.links[0]?.ours === false, JSON.stringify(facts.links[0]));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 3. a link that came with the file: change it, then delete it ------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'linked.pdf'));
  await settled(win);
  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 8000 });

  // change where it goes, from the panel
  const found = (await links(win))[0];
  await win.evaluate(([pageId, id]) => {
    window.__inkleaf.editor.setTool('select');
    window.__inkleaf.editor.select({ pageId, id });
  }, [found.pageId, found.id]);
  await win.waitForSelector('.link-where');
  await win.click('.insp-actions .btn');
  await win.waitForSelector('.link-dialog', { timeout: 5000 });
  await win.click('.link-choice:nth-of-type(1)');
  await win.fill('.link-dialog input[aria-label="Web address"]', 'https://example.com/changed');
  await win.click('.modal-actions .btn-primary');
  await win.waitForSelector('.modal', { state: 'detached', timeout: 5000 });

  const changed = (await links(win))[0];
  check('the change lands on the link', changed?.target.kind === 'url' && changed.target.url === 'https://example.com/changed', JSON.stringify(changed?.target));

  const changedFile = path.join(out, 'link-changed.pdf');
  const warnings = await save(win, changedFile);
  check('saved without warnings', warnings.length === 0, warnings.join('; '));
  const facts = pdfFacts(changedFile);
  check('the file’s old link was replaced, not added to', facts.links.length === 1, JSON.stringify(facts.links));
  check('and the one link now carries the new address', facts.links[0]?.uri === 'https://example.com/changed' && facts.links[0]?.ours === true, JSON.stringify(facts.links[0]));
  check('the comment beside it is untouched', (await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.annots(doc.pages[0].id).filter((a) => a.type === 'note').length;
  })) === 1);

  // delete it, the way he would: select it and press Delete
  await win.evaluate(([pageId, id]) => window.__inkleaf.editor.select({ pageId, id }), [changed.pageId, changed.id]);
  await win.keyboard.press('Delete');
  check('Delete takes the link away', (await links(win)).length === 0);

  const deletedFile = path.join(out, 'link-deleted.pdf');
  await save(win, deletedFile);
  const after = pdfFacts(deletedFile);
  check('the saved file has no link at all', after.links.length === 0, JSON.stringify(after.links));
  check('and it still has its three pages', after.pages === 3);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 4. deleting the page a link points at -----------------------------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'linked.pdf'));
  await settled(win);
  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 8000 });

  const target = await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    const link = doc.annots(doc.pages[0].id).find((a) => a.type === 'link');
    return link?.target?.pageId ?? null;
  });
  check('the link points at the last page', target === (await win.evaluate(() => window.__inkleaf.getDoc().pages.at(-1).id)));

  await win.evaluate((pageId) => {
    const doc = window.__inkleaf.getDoc();
    doc.deletePages([pageId]);
  }, target);
  check('the link went with the page it pointed at', (await links(win)).length === 0);

  const file = path.join(out, 'link-page-gone.pdf');
  await save(win, file);
  const facts = pdfFacts(file);
  check('two pages left, no link', facts.pages === 2 && facts.links.length === 0, JSON.stringify(facts));
  // no page may be left behind outside the tree: the cleanup pass proves it
  const stray = execFileSync('python3', ['-c', `
import json, sys, subprocess
d = json.loads(subprocess.check_output(['qpdf', '--json', sys.argv[1]]))
pages = [k for k, v in d['objects'].items() if isinstance(v, dict) and v.get('/Type') == '/Page']
print(len(pages) - len(d['pages']))
`, file]).toString().trim();
  check('and no page left outside the page tree', stray === '0', `${stray} stray pages`);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 5. following a link ------------------------------------------------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'linked.pdf'));
  await settled(win);
  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 8000 });

  const lastPage = await win.evaluate(() => window.__inkleaf.getDoc().pages.at(-1).id);
  await win.evaluate(() => window.__inkleaf.editor.setTool('hand'));
  const middle = await at(win, 0, 136, 715);
  await win.mouse.click(middle.x, middle.y);
  await win.waitForFunction((id) => window.__inkleaf.viewer.currentPageId === id, lastPage, { timeout: 5000 });
  check('a click with the Hand tool goes where the link points', (await win.evaluate(() => window.__inkleaf.viewer.currentPageId)) === lastPage);

  // a web address: the address leaves the app through one guarded call. The
  // main process is where it leaves from, so that is where it is watched.
  await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    doc.addAnnot(doc.pages[0].id, {
      id: 'link_web_test', type: 'link', x: 72, y: 600, w: 150, h: 20,
      target: { kind: 'url', url: 'https://example.com/from-the-window' },
      border: { color: '#1a73e8', width: 0, style: 'solid', highlight: 'none' },
    });
    doc.commit();
    window.__inkleaf.viewer.scrollToPage(doc.pages[0].id, false);
    window.__inkleaf.editor.setTool('select');
  });
  await app.evaluate(({ shell }) => {
    globalThis.__opened = [];
    shell.openExternal = (url) => { globalThis.__opened.push(url); return Promise.resolve(); };
  });
  const spot = await at(win, 0, 140, 610);
  await win.keyboard.down('Control');
  await win.mouse.click(spot.x, spot.y);
  await win.keyboard.up('Control');
  await win.waitForTimeout(500);
  const opened = await app.evaluate(() => globalThis.__opened ?? []);
  check('Ctrl+click hands the address out to be opened', opened.length === 1 && opened[0] === 'https://example.com/from-the-window', JSON.stringify(opened));

  // and a link that tries to run something is refused by the main process,
  // even though the document says it is a web address
  await win.evaluate(() => {
    const doc = window.__inkleaf.getDoc();
    doc.addAnnot(doc.pages[0].id, {
      id: 'link_bad_test', type: 'link', x: 72, y: 560, w: 150, h: 20,
      target: { kind: 'url', url: 'javascript:alert(1)' },
      border: { color: '#1a73e8', width: 0, style: 'solid', highlight: 'none' },
    });
    doc.commit();
  });
  const badSpot = await at(win, 0, 140, 570);
  await win.keyboard.down('Control');
  await win.mouse.click(badSpot.x, badSpot.y);
  await win.keyboard.up('Control');
  await win.waitForTimeout(500);
  const openedAfter = await app.evaluate(() => globalThis.__opened ?? []);
  check('a javascript: address never leaves the app', openedAfter.length === 1, JSON.stringify(openedAfter));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 6. in Arabic ------------------------------------------------------------

{
  // the language is read once at start-up, from the profile
  const profile = fs.mkdtempSync(path.join(out, 'profile-ar-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, path.join(fixtures, 'linked.pdf')],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.waitForFunction(() => {
    const doc = window.__inkleaf.getDoc();
    return !!doc && doc.pages.some((p) => doc.annots(p.id).some((a) => a.type === 'link'));
  }, null, { timeout: 8000 });

  check('the window is in Arabic', (await win.evaluate(() => document.documentElement.dir)) === 'rtl');
  const found = (await links(win))[0];
  await win.evaluate(([pageId, id]) => {
    window.__inkleaf.editor.setTool('select');
    window.__inkleaf.editor.select({ pageId, id });
  }, [found.pageId, found.id]);
  await win.waitForSelector('.link-where');
  if (shots) await win.screenshot({ path: path.join(shots, 'link-panel-arabic.png') });

  // every visible word of the panel, with the address and the units taken out
  const english = async (selector) => win.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return ['(missing)'];
    const text = el.innerText.replace(/https?:\/\/\S+/g, ' ').replace(/\b\d+(\.\d+)?\b/g, ' ');
    return (text.match(/[A-Za-z][A-Za-z’']{2,}/g) ?? []).filter((w) => !['example', 'com', 'http', 'https', 'InkLeaf', 'PDF', 'Ctrl', 'Del', 'Alt', 'Shift', 'Esc', 'Tab', 'Enter'].includes(w));
  }, selector);
  const panelWords = await english('.inspector, #inspector');
  check('the Link panel has no English left', panelWords.length === 0, panelWords.join(', '));

  await win.click('.insp-actions .btn');
  await win.waitForSelector('.link-dialog', { timeout: 5000 });
  // the dialog has to be opaque in its very first frame. A dialog that fades in
  // along with its dim is see-through for those 140 ms, and the page shows
  // through it while it opens
  const firstFrame = await win.evaluate(() => {
    const backdrop = document.querySelector('.modal-backdrop');
    const dialog = document.querySelector('.link-dialog');
    const style = getComputedStyle(backdrop);
    const colour = style.backgroundColor;
    const clear = colour === 'rgba(0, 0, 0, 0)' || colour === 'transparent';
    return {
      backdrop: style.opacity, dialog: getComputedStyle(dialog).opacity,
      fades: style.transitionProperty.includes('opacity'), colour, clear,
    };
  });
  // both halves in one check, so a fix for one cannot be bought by breaking the
  // other: the dialog is opaque from the first frame AND the page behind it is
  // dimmed, which is what the first version of this fix got wrong
  check('the dialog is opaque the moment it opens, over a dimmed page',
    firstFrame.backdrop === '1' && firstFrame.dialog === '1' && !firstFrame.fades && !firstFrame.clear,
    JSON.stringify(firstFrame));
  if (shots) await win.screenshot({ path: path.join(shots, 'link-dialog-arabic-firstframe.png') });
  // and the picture that ships is taken once the dim has finished coming in
  await win.waitForFunction(() => {
    const colour = getComputedStyle(document.querySelector('.modal-backdrop')).backgroundColor;
    const alpha = Number(colour.slice(0, -1).split(',').pop());
    return alpha > 0.44;
  }, null, { timeout: 3000 });
  await win.waitForTimeout(60);
  if (shots) await win.screenshot({ path: path.join(shots, 'link-dialog-arabic.png') });

  // nothing of the page may be above the dialog: every point inside it belongs
  // to the dialog, however the page is scrolled and whatever it has drawn
  const above = await win.evaluate(() => {
    const dialog = document.querySelector('.link-dialog');
    const box = dialog.getBoundingClientRect();
    const points = [[box.left + 20, box.top + 20], [box.left + box.width / 2, box.top + box.height / 2], [box.right - 20, box.bottom - 20]];
    return points.filter(([x, y]) => !dialog.contains(document.elementFromPoint(x, y)));
  });
  check('nothing of the page paints over the dialog', above.length === 0, JSON.stringify(above));
  const dialogWords = await english('.link-dialog');
  check('the Create Link dialog has no English left', dialogWords.length === 0, dialogWords.join(', '));
  check('the address box stays left to right', (await win.evaluate(() => document.querySelector('.link-dialog input[aria-label]')?.dir)) === 'ltr');

  // and the four choices read right to left, in the order they were written
  const order = await win.evaluate(() => {
    const rows = [...document.querySelectorAll('.link-choice')].map((el) => el.getBoundingClientRect().top);
    return rows.every((top, i) => i === 0 || top > rows[i - 1]);
  });
  check('the destination choices run down the panel', order);

  await win.keyboard.press('Escape');
  await win.waitForSelector('.link-dialog', { state: 'detached', timeout: 5000 });
  // a second dialog over the same page, to check the rule is not the link
  // dialog's own: the language list
  await win.evaluate(() => { void window.__inkleaf.run('language'); });
  await win.waitForSelector('.modal', { timeout: 5000 });
  await win.waitForFunction(() => getComputedStyle(document.querySelector('.modal-backdrop')).opacity === '1', null, { timeout: 3000 });
  const above2 = await win.evaluate(() => {
    const dialog = document.querySelector('.modal');
    const box = dialog.getBoundingClientRect();
    const points = [[box.left + 20, box.top + 20], [box.left + box.width / 2, box.top + box.height / 2]];
    return points.filter(([x, y]) => !dialog.contains(document.elementFromPoint(x, y)));
  });
  check('and nothing of the page paints over another dialog either', above2.length === 0, JSON.stringify(above2));
  // what the dialog is up against: every layer the page paints on, and the
  // dialog's own backdrop
  const layers = await win.evaluate(() => {
    const z = (el) => Number(getComputedStyle(el).zIndex) || 0;
    const page = [...document.querySelectorAll('#workspace canvas, #workspace .page, #workspace .overlay, #workspace .annots')].map((el) => ({ cls: el.className || el.tagName, z: z(el) }));
    const backdrop = document.querySelector('.modal-backdrop');
    return { topPageLayer: Math.max(0, ...page.map((p) => p.z)), backdrop: z(backdrop), count: page.length };
  });
  check('the dialog backdrop sits above every layer of the page', layers.backdrop > layers.topPageLayer, JSON.stringify(layers));
  await win.keyboard.press('Escape');
  await win.waitForSelector('.modal', { state: 'detached', timeout: 5000 }).catch(() => {});

  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

// --- 7. cancelling leaves nothing behind -------------------------------------

{
  const { app, win, errors } = await launch(path.join(fixtures, 'paragraph.pdf'));
  await settled(win);
  const before = (await links(win)).length;
  await win.evaluate(() => window.__inkleaf.run('link'));
  const from = await at(win, 0, 300, 500);
  const to = await at(win, 0, 460, 522);
  await drag(win, from, to);
  await win.waitForSelector('.link-dialog', { timeout: 5000 });
  await win.keyboard.press('Escape');
  await win.waitForSelector('.link-dialog', { state: 'detached', timeout: 5000 });
  check('cancel leaves no link and no outline', (await links(win)).length === before);
  check('and the box outline is gone', (await win.evaluate(() => document.querySelectorAll('.link-rect').length)) === 0);
  check('no page errors', errors.length === 0, errors.join(' | '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await closeApp(app);
}

console.log(`saved files: ${out}`);
console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
