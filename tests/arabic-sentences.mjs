// SPDX-License-Identifier: GPL-3.0-or-later
// The Arabic sentences that are not labels: the find-and-replace rules, the
// Quick Access Toolbar's own menu and dialog, the drawing hints on the rail, the
// scan/OCR explanation, and the notice and error messages. Each one is read off
// the screen after the app has rendered it, then compared with the Arabic in
// ar.json and checked for Latin letters left inside it.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-sentences.mjs
//
// The expected text is built here from ar.json with its own copy of the
// fingerprint and the plural rules, so a string that fell back to English, or
// to a different plural branch than Arabic asks for, fails rather than passes.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the app's own fingerprint and plural rules, copied ---------------------------
function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/i18n/ar.json'), 'utf8')).strings;
const arabicOf = (english) => catalog[fingerprint(english)] ?? null;

/** {name} and {name, plural, zero {…} one {…} …}, the subset the app formats. */
function fill(template, vars = {}) {
  const closing = (s, open) => {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}' && --depth === 0) return i;
    }
    return -1;
  };
  const rules = new Intl.PluralRules('ar');
  let out = '';
  for (let i = 0; i < template.length; ) {
    if (template[i] !== '{') { out += template[i++]; continue; }
    const end = closing(template, i);
    if (end < 0) { out += template.slice(i); break; }
    const inner = template.slice(i + 1, end);
    const comma = inner.indexOf(',');
    if (comma < 0) {
      const v = vars[inner.trim()];
      out += v === undefined ? `{${inner}}` : String(v);
    } else {
      const name = inner.slice(0, comma).trim();
      const rest = inner.slice(comma + 1);
      const kind = rest.slice(0, rest.indexOf(',')).trim();
      const body = rest.slice(rest.indexOf(',') + 1);
      const options = new Map();
      for (let j = 0; j < body.length; ) {
        const brace = body.indexOf('{', j);
        if (brace < 0) break;
        const label = body.slice(j, brace).trim();
        const stop = closing(body, brace);
        options.set(label, body.slice(brace + 1, stop));
        j = stop + 1;
      }
      const value = vars[name];
      const n = Number(value);
      const chosen = kind === 'plural'
        ? options.get(`=${n}`) ?? options.get(rules.select(n)) ?? options.get('other')
        : options.get(String(value)) ?? options.get('other');
      out += fill((chosen ?? '').replace(/#/g, String(n)), vars);
    }
    i = end + 1;
  }
  return out;
}

// --- what counts as English left inside an Arabic sentence ------------------------
// Font names, file paths, version strings and key names are allowed; anything
// else Latin is a miss.
const ALLOWED = [/^OCR$/, /^PDF$/, /^Shift$/, /^Ctrl\+Z$/, /^Esc$/, /^Enter$/, /^InkLeaf$/, /^pt$/, /^A4$/];
function latinLeft(text) {
  const bare = text
    .replace(/(?:~?\/[\w.\-]*[\w\-])+/g, ' ')   // unix paths
    .replace(/\{\w+\}/g, ' ')                    // a placeholder that was never filled
    .replace(/[A-Za-z]:\\[^\s]*/g, ' ')          // windows paths
    .replace(/\bv?\d+(?:\.\d+)+\b/g, ' ')        // versions
    .replace(/\d+/g, ' ');
  return (bare.match(/[A-Za-z][A-Za-z0-9_+.]*/g) ?? []).filter((w) => !ALLOWED.some((r) => r.test(w)));
}

/** Reads what the screen shows and holds it to the Arabic in ar.json. */
function shows(label, actual, english, vars = {}) {
  const template = arabicOf(english);
  if (template === null) {
    check(label, false, `no Arabic for "${english}" in ar.json`);
    return;
  }
  const expected = fill(template, vars);
  const text = (actual ?? '').trim();
  const latin = latinLeft(text);
  const ok = text === expected && latin.length === 0;
  check(label, ok, ok ? '' : `shown: ${JSON.stringify(text)}\n      expected: ${JSON.stringify(expected)}${latin.length ? `\n      latin left: ${JSON.stringify(latin)}` : ''}`);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ar-sentences-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

async function launch(file) {
  const app = await electron.launch({
    args: ['--no-sandbox', root, path.join(root, 'tests/fixtures', file)],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
  await win.waitForTimeout(1200);
  // the ribbon hides the command bar and the rail; the rail's cards are part of what
  // this test looks at, so the window is put back to the command bar layout
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForTimeout(800);
  return { app, win };
}

const text = (win, sel) => win.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? null, sel);
const attr = (win, sel, name) => win.evaluate(([s, n]) => document.querySelector(s)?.getAttribute(n) ?? null, [sel, name]);
const toasts = (win) => win.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim()));
const lastToast = async (win) => (await toasts(win)).at(-1) ?? '';

// =================================================================================
// 1. the find and replace bar, and the rules it shows when it will not replace
// =================================================================================
{
  const { app, win } = await launch('split.pdf');
  check('the window is in Arabic', (await win.evaluate(() => document.documentElement.dir)) === 'rtl');

  await win.evaluate(() => window.__inkleaf.run('find'));
  await win.waitForTimeout(500);
  shows('the find field asks in Arabic', await attr(win, '.find-input', 'placeholder'), 'Find in document');

  // open the replace row
  await win.click('.find-bar button[aria-expanded]');
  await win.waitForTimeout(400);
  shows('the replace field asks in Arabic', await attr(win, '.find-replace-input', 'placeholder'), 'Replace with');
  const actions = await win.evaluate(() => [...document.querySelectorAll('.find-replace .find-action')].map((b) => b.textContent.trim()));
  shows('the Replace button', actions[0], 'Replace');
  shows('the Replace all button', actions[1], 'Replace all');
  await win.screenshot({ path: '/downloads/arabic-find-bar.png' });

  // a phrase that runs over the end of a line: the rule that says so
  await win.fill('.find-input', 'lobby, and guests');
  await win.waitForTimeout(900);
  const note = await text(win, '.find-note');
  console.log(`  (note for a phrase across two lines: ${JSON.stringify(note)})`);
  if (note) {
    const crossLine = arabicOf('Those words run across two lines here, so they can’t be replaced in one go.');
    const form = arabicOf('A form field is filled in, not replaced. Click the field to change its answer.');
    check('a phrase that runs over two lines is refused in Arabic', note === crossLine || note === form,
      `shown: ${JSON.stringify(note)}`);
  }
  await win.screenshot({ path: '/downloads/arabic-find-rule.png' });

  // replace every match: the count, in Arabic plurals
  await win.fill('.find-input', 'the');
  await win.fill('.find-replace-input', 'هذا');
  await win.waitForTimeout(900);
  const count = await text(win, '.find-count');
  console.log(`  (matches found: ${JSON.stringify(count)})`);
  await win.click('.find-replace .find-action >> nth=1');
  await win.waitForTimeout(1000);
  const replaced = await lastToast(win);
  const done = Number((replaced.match(/[\d٠-٩]+/) ?? ['0'])[0].replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))));
  shows(`the replace count for ${done} matches`, replaced, 'Replaced {count, plural, one {# match} other {# matches}}.', { count: done });
  await win.screenshot({ path: '/downloads/arabic-find-replaced.png' });

  // and once a line has been replaced, saying so
  const after = await text(win, '.find-note');
  console.log(`  (note after replacing: ${JSON.stringify(after)})`);
  if (after) shows('a line already replaced says so in Arabic', after, 'That line has already been replaced here.');

  // the page is put back before the rest of the shots, so they show the document
  await win.evaluate(() => window.__inkleaf.run('undo'));
  await win.keyboard.press('Escape');
  await win.waitForTimeout(700);

  // ===============================================================================
  // 2. the Quick Access Toolbar: its own menu, its dialog, the button's menu
  // ===============================================================================
  shows('the Customize button says what it does', await attr(win, '.qat-customize', 'aria-label'), 'Customize Quick Access Toolbar…');
  await win.click('.qat-customize');
  await win.waitForTimeout(400);
  const popup = await win.evaluate(() => [...document.querySelectorAll('#menus .menu-item .menu-label')].map((n) => n.textContent.trim()));
  shows('its menu offers Customize', popup.at(-1), 'Customize Quick Access Toolbar…');
  await win.screenshot({ path: '/downloads/arabic-qat-menu.png' });

  await win.click('#menus .menu-item');
  await win.waitForTimeout(600);
  shows('the dialog has a title', await text(win, '.modal-title'), 'Customize Quick Access Toolbar');
  shows('the dialog explains itself', await text(win, '.qat-customize-hint'), 'Tick a command to show it in the Quick Access Toolbar. Use the arrows to change its order.');
  const headings = await win.evaluate(() => [...document.querySelectorAll('.qat-customize-list .menu-heading')].map((n) => n.textContent.trim()));
  shows('the pinned group is headed in Arabic', headings[0], 'In the Quick Access Toolbar');
  const listed = await win.evaluate(() => [...document.querySelectorAll('.qat-customize-label')].map((n) => n.textContent.trim()));
  const ids = listed.filter((name) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(name));
  check('no command id stands in for a name', ids.length === 0, JSON.stringify(ids));
  console.log(`  (commands listed: ${listed.length}, none in Latin: ${listed.every((n) => !/[A-Za-z]/.test(n) || /Ctrl|Shift/.test(n))})`);
  await win.screenshot({ path: '/downloads/arabic-qat-dialog.png' });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);

  // the toolbar button's own right-click menu
  // the toolbar button's own right-click menu: whichever bar is on screen
  const barButton = await win.evaluate(() => {
    const shown = [...document.querySelectorAll('.ribbon button[data-command], #commandbar button[data-command]')]
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .find((x) => x.r.width > 4 && x.r.height > 4 && !x.b.disabled);
    if (!shown) return null;
    return { x: shown.r.left + shown.r.width / 2, y: shown.r.top + shown.r.height / 2, command: shown.b.dataset.command };
  });
  if (!barButton) throw new Error('no toolbar button on screen to right-click');
  await win.mouse.click(barButton.x, barButton.y, { button: 'right' });
  await win.waitForTimeout(400);
  const ctx = await win.evaluate(() => [...document.querySelectorAll('#menus .menu-item .menu-label')].map((n) => n.textContent.trim()));
  const addTo = arabicOf('Add to Quick Access Toolbar');
  const removeFrom = arabicOf('Remove from Quick Access Toolbar');
  check('a toolbar button offers to pin itself, in Arabic', ctx[0] === addTo || ctx[0] === removeFrom, `shown: ${JSON.stringify(ctx[0])}`);
  shows('and the same menu offers Customize', ctx.at(-1), 'Customize Quick Access Toolbar…');
  await win.screenshot({ path: '/downloads/arabic-qat-context.png' });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(300);

  // ===============================================================================
  // 3. the drawing hints, from the rail's own cards
  // ===============================================================================
  // The rail carries one Shapes button, so its card describes the shape it is
  // showing; the other shapes are picked from its menu first.
  const shapesCard = async (label, english, shot) => {
    await win.hover('.rail-tool[data-shapes]');
    await win.waitForTimeout(800);
    shows(label, await text(win, '#tool-tip .tool-tip-text'), english);
    if (shot) await win.screenshot({ path: shot });
  };
  const pickShape = async (name, tool) => {
    const want = arabicOf(name);
    await win.click('.rail-tool[data-shapes]');
    await win.waitForTimeout(500);
    // The first click arms the shape the button is showing; the second opens the
    // gallery. Click again only when no gallery came up, so this also works where
    // one click is all it takes.
    if ((await win.evaluate(() => document.querySelectorAll('#menus .menu-item').length)) === 0) {
      await win.click('.rail-tool[data-shapes]');
      await win.waitForTimeout(500);
    }
    const spot = await win.evaluate((label) => {
      const item = [...document.querySelectorAll('#menus .menu-item')]
        .find((b) => (b.querySelector('.menu-label')?.textContent ?? '').trim() === label);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, want);
    if (!spot) return { found: false, button: null, tool: null };
    await win.mouse.click(spot.x, spot.y);
    await win.waitForTimeout(800);
    const state = await win.evaluate(() => ({
      button: document.querySelector('[data-shapes]')?.dataset.tool ?? null,
      tool: window.__inkleaf.editor.tool,
    }));
    return { found: true, ...state, tool };
  };

  await shapesCard('the rectangle hint',
    'Drag to draw a rectangle. Click Shapes to pick an ellipse, line, arrow, cloud, polygon or callout instead.',
    '/downloads/arabic-hint-rect.png');
  for (const [name, tool, english, shot] of [
    ['Line', 'line', 'Drag to draw a line. Hold Shift to snap to 45°.', '/downloads/arabic-hint-line.png'],
    ['Ellipse', 'ellipse', 'Drag to draw an ellipse. Hold Shift for a perfect circle.', null],
    ['Callout', 'callout', 'Click the spot the callout is about, then type.', null],
    ['Cloud', 'cloud', 'Drag around an area to put a cloud outline round it.', null],
  ]) {
    const state = await pickShape(name, tool);
    check(`the Shapes button switches to ${name}`,
      state.found && state.button === tool && state.tool === tool,
      JSON.stringify({ found: state.found, button: state.button, tool: state.tool }));
    await shapesCard(`the ${name} hint`, english, shot);
  }
  await win.mouse.move(640, 500);
  await win.waitForTimeout(300);

  // ===============================================================================
  // 4. the notices: the input log, and a page deleted
  // ===============================================================================
  await win.evaluate(() => window.__inkleaf.run('gesture-log'));
  await win.waitForTimeout(800);
  const log = await lastToast(win);
  const logFile = (log.match(/~?\/[\w.\-/]*[\w\-]/) ?? [''])[0];
  console.log(`  (input log toast: ${JSON.stringify(log)} / file: ${JSON.stringify(logFile)})`);
  shows('the input log notice', log.replace(logFile, '{file}'), 'Writing input events to {file}. Now press a picture and drag it, then send that file.', { file: '{file}' });
  await win.screenshot({ path: '/downloads/arabic-notice-log.png' });

  await win.evaluate(() => window.__inkleaf.run('delete-pages'));
  await win.waitForTimeout(900);
  shows('the page-deleted notice', await lastToast(win), 'Deleted page {page}. Press Ctrl+Z to undo.', { page: 1 });
  await win.screenshot({ path: '/downloads/arabic-notice-deleted.png' });

  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

// =================================================================================
// 5. the scan: the explanation, and the line that points at OCR afterwards
// =================================================================================
{
  const { app, win } = await launch('scan.pdf');
  await win.evaluate(() => window.__inkleaf.editor.setTool('edit-text'));
  await win.waitForTimeout(400);
  const spot = await win.evaluate(() => {
    const r = document.querySelector('.page').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await win.mouse.click(spot.x, spot.y);
  await win.waitForTimeout(1200);
  const title = await text(win, '.modal-title');
  if (!title) {
    check('clicking a scan with the text tool explains why nothing happened', false, 'no dialog appeared');
  } else {
    shows('the scan dialog has a title', title, 'This page has no text to edit');
    shows('and explains the scan', await text(win, '.modal-text'),
      'It looks like a scan, so there are no words to change yet. Recognise text (OCR) reads them, and then you can search, copy and edit them. The page looks exactly the same afterwards.');
    const buttons = await win.evaluate(() => [...document.querySelectorAll('.modal-actions button')].map((b) => b.textContent.trim()));
    shows('its button offers OCR', buttons.at(-1), 'Recognise text…');
    await win.screenshot({ path: '/downloads/arabic-scan-dialog.png' });
    await win.keyboard.press('Escape');
    await win.waitForTimeout(600);

    // the second click, where the dialog has already been shown once
    await win.mouse.click(spot.x, spot.y);
    await win.waitForTimeout(900);
    shows('the line pointing at OCR afterwards', await lastToast(win),
      'This page is a picture of text. Tools › Recognise text (OCR) reads the words so you can change them.');
    await win.screenshot({ path: '/downloads/arabic-scan-toast.png' });
  }
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshots in /downloads: arabic-find-bar.png, arabic-find-rule.png, arabic-find-replaced.png, arabic-qat-menu.png, arabic-qat-dialog.png, arabic-qat-context.png, arabic-hint-line.png, arabic-hint-rect.png, arabic-notice-log.png, arabic-notice-deleted.png, arabic-scan-dialog.png, arabic-scan-toast.png');
process.exit(failures ? 1 : 0);
