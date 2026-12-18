// SPDX-License-Identifier: GPL-3.0-or-later
// The Header and Footer window, in Arabic, over an Arabic document: six slots
// with a header set, the preview paged on to a later page, a page number and a
// Bates number inserted as macros, a saved template, and a page range. Not an
// assertion suite first of all, a look at the window, so a mirrored panel or a
// broken bidi run cannot pass unseen.
//
//   node scripts/build.mjs && xvfb-run -a node tests/header-footer-shots.mjs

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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-hf-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1360, height: 940 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 20000 });
console.log('  device pixels per CSS pixel:', await win.evaluate(() => window.devicePixelRatio));

const rtl = await win.evaluate(() => document.documentElement.dir || getComputedStyle(document.body).direction);
check('the interface is right to left', rtl === 'rtl', rtl);

// an Arabic document, so the preview is judged over Arabic pages
const arabicBytes = await win.evaluate(async () => {
  const page = (n) => `<div style="page-break-after:always;padding:26mm 20mm;font-family:'Noto Sans Arabic',serif;font-size:15pt;line-height:2;direction:rtl;text-align:right">
    <h1 style="font-size:20pt;margin:0 0 10mm">تقرير المبيعات — الربع الأخير ${n}</h1>
    <p>هذا تقرير داخلي عن حركة المبيعات في الربع الأخير من العام، مع ملاحظات على الأصناف الأكثر طلبًا في السوق المصري.</p>
    <p>الأرقام الواردة هنا أولية ولم تُعتمد بعد من قسم الحسابات، وتبقى سريّة حتى إشعار آخر.</p>
    <p>الصفحة ${n} من التقرير.</p></div>`;
  const bytes = await window.inkleaf.htmlToPdf(`<html dir="rtl" lang="ar"><body>${page(1)}${page(2)}${page(3)}</body></html>`, { margin: 0 });
  await window.__inkleaf.openFile({ name: 'تقرير عربي.pdf', path: null, data: bytes });
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
});
check('an Arabic document is open', arabicBytes.length > 1000, String(arabicBytes.length));
await win.waitForFunction(() => window.__inkleaf.getDoc()?.pages.length === 3, null, { timeout: 15000 });
await win.waitForTimeout(800);

void win.evaluate(() => window.__inkleaf.run('header-footer'));
await win.waitForSelector('.hf-window', { timeout: 10000 });
await win.waitForFunction(() => {
  const canvas = document.querySelector('.hf-page');
  return canvas && canvas.width > 10;
}, null, { timeout: 20000 });

const slots = win.locator('.hf-group .hf-slots');
const headerLeft = slots.nth(0).locator('input').nth(0);
const headerRight = slots.nth(0).locator('input').nth(2);
const footerCentre = slots.nth(1).locator('input').nth(1);
const footerRight = slots.nth(1).locator('input').nth(2);
const overlayLines = () => win.evaluate(() => [...document.querySelectorAll('.hf-line')].map((el) => `${el.dataset.slot}:${el.textContent}`));

// the preview opens at fit, so the whole page - and both header slots - are in
// view before anything is touched. The route moved from 150%; the subject, a
// preview a person can read and trust at first sight, did not.
const defaultZoom = await win.locator('.hf-zoom').inputValue();
const defaultWidth = await win.evaluate(() => Math.round(document.querySelector('.hf-page').getBoundingClientRect().width));
check('the preview opens at fit, with the page whole', defaultZoom === 'fit' && defaultWidth > 300, `${defaultZoom} ${defaultWidth}`);

// the six boxes keep the page's own order: left on the left, in Arabic too
const order = await win.evaluate(() => {
  const row = document.querySelectorAll('.hf-slots')[0];
  return [...row.querySelectorAll('input')].map((i) => Math.round(i.getBoundingClientRect().left));
});
check('the left slot is drawn leftmost, in the right-to-left window', order[0] < order[1] && order[1] < order[2], JSON.stringify(order));

// 1. a header set
await headerLeft.fill('تقرير سري — قسم المبيعات');
await headerRight.fill('١٨ ديسمبر ٢٠٢٦');
await win.waitForTimeout(500);
const drawn = await overlayLines();
check('the header text is drawn on the preview page', drawn.some((text) => text.includes('تقرير سري')), JSON.stringify(drawn));
// the drawn line sits inside the page, at the margin, not clipped by the panel
const geometry = await win.evaluate(() => {
  const sheet = document.querySelector('.hf-sheet').getBoundingClientRect();
  const page = document.querySelector('.hf-page').getBoundingClientRect();
  const line = document.querySelector('.hf-line').getBoundingClientRect();
  return { sheetH: Math.round(sheet.height), pageH: Math.round(page.height), inside: line.top >= sheet.top && line.bottom <= sheet.bottom && line.left >= sheet.left && line.right <= sheet.right, offset: Math.round(line.left - page.left) };
});
check('the preview sheet is exactly the page', Math.abs(geometry.sheetH - geometry.pageH) <= 2, JSON.stringify(geometry));
check('the header line sits inside the page, at its margin', geometry.inside && geometry.offset > 10, JSON.stringify(geometry));
await win.locator('.modal').screenshot({ path: '/downloads/hf-1-window-header.png' });

// 2. a page number, inserted as a macro into the footer's centre slot
await footerCentre.click();
await win.locator('.hf-macro').selectOption('page');
await win.locator('.hf-insert').click();
await win.waitForTimeout(400);
check('the page-number macro lands in the focused slot', (await footerCentre.inputValue()) === '{page}', await footerCentre.inputValue());
check('the macro prints a number, not the token', (await overlayLines()).some((line) => /footer-center:\d/.test(line)), JSON.stringify(await overlayLines()));
await win.locator('.modal').screenshot({ path: '/downloads/hf-3-page-number.png' });

// 3. the preview paged on, so a later page shows its own number
await win.locator('.hf-next').click();
await win.locator('.hf-next').click();
await win.waitForTimeout(800);
const counter = (await win.locator('.hf-counter').textContent()) ?? '';
check('the preview counts in Arabic-Indic digits', /[٠-٩]/.test(counter), counter);
check('the later page is numbered 3, not 1', (await overlayLines()).includes('footer-center:3'), JSON.stringify(await overlayLines()));
const footerBox = await win.evaluate(() => {
  const sheet = document.querySelector('.hf-sheet').getBoundingClientRect();
  const line = [...document.querySelectorAll('.hf-line')].find((el) => el.dataset.slot === 'footer-center')?.getBoundingClientRect();
  return line ? { bottom: Math.round(sheet.bottom - line.bottom), inside: line.bottom <= sheet.bottom + 1 } : null;
});
check('the footer line lands at the bottom of the page, not cut off', !!footerBox && footerBox.inside && footerBox.bottom > 10 && footerBox.bottom < 60, JSON.stringify(footerBox));
await win.locator('.modal').screenshot({ path: '/downloads/hf-2-preview-later-page.png' });

// the page as the preview really drew it, at its own resolution
const native = await win.evaluate(() => document.querySelector('.hf-page').toDataURL('image/png'));
fs.writeFileSync('/downloads/hf-8-preview-native.png', Buffer.from(native.split(',')[1], 'base64'));

// the preview zoomed, so the page's own text and the slots on it can be read
await win.locator('.hf-zoom').selectOption('1.5');
await win.waitForTimeout(900);
await win.locator('.hf-preview').screenshot({ path: '/downloads/hf-7-preview-zoom.png' });
const zoomed = await win.evaluate(() => Math.round(document.querySelector('.hf-page').getBoundingClientRect().width));
check('zooming the preview makes the page bigger', zoomed > 700, String(zoomed));
await win.locator('.hf-zoom').selectOption('fit');
await win.waitForTimeout(700);

// 4. the page-number macro's own settings, as Foxit gives the macro
await win.locator('.hf-row-wrap button').nth(0).click();
await win.waitForTimeout(400);
const formatTitle = await win.locator('.modal-title').last().textContent();
check('the page-number format window opens', /تنسيق/.test(formatTitle ?? ''), formatTitle ?? '');
await win.locator('.modal').last().screenshot({ path: '/downloads/hf-5-number-format.png' });
await win.locator('.modal').last().locator('.field-input').nth(0).selectOption('arabic-indic');
await win.waitForTimeout(250);
const sampleText = await win.locator('.modal').last().locator('.hf-sample').textContent();
check('the format window shows its sample in Arabic-Indic digits', /[٠-٩]/.test(sampleText ?? ''), sampleText ?? '');
await win.locator('.modal').last().locator('.btn-primary').click();
await win.waitForTimeout(500);
check('the preview prints the page number in Arabic-Indic digits', (await overlayLines()).some((line) => /footer-center:[٠-٩]/.test(line)), JSON.stringify(await overlayLines()));

// 5. a Bates number in the footer's right slot
await footerRight.click();
await win.locator('.hf-macro').selectOption('bates');
await win.locator('.hf-insert').click();
await win.waitForTimeout(500);
const batesTitle = await win.locator('.modal-title').last().textContent();
check('inserting a Bates number asks for its settings', /بيتس/.test(batesTitle ?? ''), batesTitle ?? '');
await win.locator('.modal').last().screenshot({ path: '/downloads/hf-6-bates.png' });
await win.locator('.modal').last().locator('.field-input').nth(4).fill('AB-');
await win.waitForTimeout(250);
await win.locator('.modal').last().locator('.btn-primary').click();
await win.waitForTimeout(500);
const batesLines = await overlayLines();
check('the Bates number prints padded, with its prefix', batesLines.some((line) => /footer-right:AB-00000\d/.test(line)), JSON.stringify(batesLines));

// 6. a template saved, then applied again
await win.locator('.hf-template-save').click();
await win.waitForTimeout(300);
await win.locator('.modal').last().locator('.field-input').fill('تقرير المبيعات');
await win.locator('.modal').last().locator('.btn-primary').click();
await win.waitForTimeout(500);
const savedNames = await win.locator('.hf-template option').allTextContents();
check('the template is saved and listed', savedNames.includes('تقرير المبيعات'), JSON.stringify(savedNames));
await headerLeft.fill('نص مؤقت');
await win.waitForTimeout(300);
await win.locator('.hf-template').selectOption('تقرير المبيعات');
await win.waitForTimeout(400);
check('choosing the template brings its text back', (await headerLeft.inputValue()) === 'تقرير سري — قسم المبيعات', await headerLeft.inputValue());

// 7. Arabic-Indic digits in the numeric fields
const marginTop = win.locator('.hf-margin').nth(0);
await marginTop.fill('١٥');
await marginTop.blur();
check('Arabic-Indic digits are accepted in a margin field', (await marginTop.inputValue()) === '15', await marginTop.inputValue());
// the range is the shared page-range control's: a mode, then the pages typed
// into one field. The route moved with the control; the subject - a range that
// takes some pages and leaves others - did not.
const rangeField = win.locator('.page-range-field');
await win.locator('.page-range input[value="range"]').check();
await rangeField.fill('٢-٣');
await rangeField.blur();
check('Arabic-Indic digits are accepted in the page range', (await rangeField.inputValue()) === '2-3', await rangeField.inputValue());

// 8. a page range: nothing on a page outside it, the header on a page inside it
await win.locator('.page-range input[value="range"]').check();
await rangeField.fill('2-3');
await rangeField.blur();
await win.waitForTimeout(300);
await win.locator('.hf-slider').fill('1');
await win.waitForTimeout(600);
check('a page outside the range shows no header or footer', (await overlayLines()).length === 0, JSON.stringify(await overlayLines()));
await win.locator('.hf-slider').fill('2');
await win.waitForTimeout(600);
check('a page inside the range shows them', (await overlayLines()).length > 0, JSON.stringify(await overlayLines()));

// 9. every page, then apply
await win.locator('.page-range input[value="all"]').check();
await win.locator('.hf-margin').nth(0).fill('36');
await win.locator('.modal .btn-primary').click();
await win.waitForTimeout(800);

const applied = await win.evaluate(() => {
  const decor = window.__inkleaf.getDoc()?.decor;
  return decor?.hf ? { header: decor.hf.header, footer: decor.hf.footer, mode: decor.hf.range.mode, numbers: decor.hf.numbers } : null;
});
check('the header and footer is saved into the document', !!applied && applied.header[0].includes('تقرير سري'), JSON.stringify(applied));
check('the footer keeps its macros', !!applied && applied.footer[1] === '{page}' && applied.footer[2] === '{bates}', JSON.stringify(applied?.footer));
check('the page-number format is kept', !!applied && applied.numbers.format === 'arabic-indic', JSON.stringify(applied?.numbers));

// the older Watermark & numbers window leaves the six slots alone
void win.evaluate(() => window.__inkleaf.run('decor'));
await win.waitForSelector('.decor-dialog', { timeout: 10000 });
const slotsHidden = await win.evaluate(() => [...document.querySelectorAll('.decor-dialog .check.strong')].every((row) => row.hidden || !/رأس|تذييل/.test(row.textContent ?? '')));
check('the older window hides its own header and footer rows', slotsHidden, String(slotsHidden));
await win.locator('.modal .btn-primary').click();
await win.waitForTimeout(600);
check('applying the older window keeps the six slots', await win.evaluate(() => !!window.__inkleaf.getDoc()?.decor.hf));

// and it is drawn on the page itself
await win.evaluate(() => window.__inkleaf.viewer.scrollToPage(window.__inkleaf.getDoc().pages[1].id));
await win.waitForTimeout(1400);
await win.screenshot({ path: '/downloads/hf-4-page-in-place.png' });

// the saved file carries it too, for a look outside the app
const exported = await win.evaluate(async () => {
  const { bytes } = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc());
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out);
});
fs.writeFileSync('/downloads/hf-export.pdf', Buffer.from(exported, 'base64'));

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
console.log('Screenshots in /downloads: hf-1-window-header.png, hf-2-preview-later-page.png, hf-3-page-number.png,');
console.log('  hf-5-number-format.png, hf-6-bates.png, hf-4-page-in-place.png, and hf-export.pdf');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
