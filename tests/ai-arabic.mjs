// SPDX-License-Identifier: GPL-3.0-or-later
// What the AI tools make of an Arabic page.
//
// Chrome writes Arabic a run at a time, one letter each. The tools used to join
// every run with a newline, so the model was handed the page one letter per
// line and answered about letters instead of words. Now runs that touch on the
// baseline join with nothing, a real gap becomes one space, and bidi marks are
// dropped - one rule, in src/renderer/page-text.ts, used by the AI tools and by
// Ask this PDF.
//
//   node --experimental-strip-types tests/ai-arabic.mjs   (the rules)
//   xvfb-run -a node tests/ai-arabic.mjs                  (and the app)

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageText } from '../src/renderer/page-text.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the rule, without an app -------------------------------------------------

// "السلام" written the way Chrome writes it: one run per letter, each touching
// the next on the baseline, with a right-to-left mark in front of the first.
const WORD = 'السلام';
const letters = [...WORD].map((ch, i) => ({ str: (i === 0 ? '\u200f' : '') + ch, x: 100 - i * 6, y: 700, width: 6, size: 12 }));
const oneWord = pageText(letters);
check('a word written a run per letter comes out whole', oneWord === WORD, JSON.stringify(oneWord));
check('and it is one line, not one letter per line', oneWord.split('\n').length === 1, JSON.stringify(oneWord.split('\n')));

const twoWords = pageText([
  ...letters,
  { str: 'عليكم', x: 28, y: 700, width: 30, size: 12 },
]);
check('a real gap between words becomes one space', twoWords === `${WORD} عليكم`, JSON.stringify(twoWords));

const wrapped = pageText([
  { str: 'عقد', x: 100, y: 700, width: 20, size: 12 },
  { str: 'إيجار', x: 300, y: 660, width: 30, size: 12 },
]);
check('a line below is a new line', wrapped === 'عقد\nإيجار', JSON.stringify(wrapped));

// --- through the app ----------------------------------------------------------

const arabic = fs.readFileSync(path.join(root, 'tests/fixtures/chrome-arabic.pdf'));
const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/chrome-arabic.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_AI_MOCK: '1', INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ai-arabic-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1500);

const pages = await win.evaluate(async (bytes) => window.__inkleaf.aiPageTexts(new Uint8Array(bytes)), [...arabic]);
const lines = pages.flatMap((p) => p.split('\n')).filter((l) => l.trim());
const singles = lines.filter((l) => l.trim().length === 1);
check('the AI tools get the page as words', lines.length > 0 && singles.length === 0, `${lines.length} lines, ${singles.length} of them one letter: ${JSON.stringify(singles.slice(0, 8))}`);
check('and the words are whole', lines.some((l) => l.includes('الطرفين')) && lines.some((l) => l.includes('سكنية')), JSON.stringify(lines.slice(0, 3)));
check('no letter is left on a line of its own', !pages.join('\n').split('\n').some((l) => /^\s*[\u0621-\u064A]\s*$/.test(l)), JSON.stringify(pages.join('\n').split('\n').slice(0, 6)));

// Ask this PDF: an Arabic question reaches the page its words are on
const filler = 'Lorem ipsum dolor sit amet, the first page says nothing about any of it.';
const excerpt = await win.evaluate(async ({ filler, arabicPage }) => {
  const pages = [filler, arabicPage, filler, filler, filler];
  return window.__inkleaf.askExcerpts(pages, 'ما موضوع عقد الإيجار في هذا المستند؟', 260);
}, { filler, arabicPage: pages[0] });
check('an Arabic question reaches the Arabic page', /\[Page 2\]/.test(excerpt.text) && excerpt.text.includes('إيجار'), excerpt.text.slice(0, 160));
check('and it is an excerpt, not the whole document', excerpt.whole === false, JSON.stringify(excerpt.whole));

// the summary body takes its direction from its own text
const direction = await win.evaluate(async () => {
  const el = await window.__inkleaf.summaryBody('## ملخص\n\nعقد إيجار شقة سكنية بين الطرفين.');
  document.body.append(el);
  const said = { attr: el.getAttribute('dir'), computed: getComputedStyle(el).direction, left: getComputedStyle(el).textAlign };
  el.remove();
  return said;
});
check('an Arabic summary reads right to left', direction.attr === 'auto' && direction.computed === 'rtl', JSON.stringify(direction));

// the transcript answer takes its direction the same way
void win.evaluate(() => window.__inkleaf.run('ai-ask')).catch(() => {});
await win.waitForSelector('.ask-input', { timeout: 15000 });
await win.locator('.ask-input').fill('ما موضوع هذا المستند؟');
await win.locator('.ask-input').press('Enter');
await win.waitForSelector('.ask-answer', { timeout: 20000 });
await win.waitForTimeout(800);
const answerDir = await win.evaluate(() => document.querySelector('.ask-answer')?.getAttribute('dir') ?? null);
check('the transcript answer takes its direction from its text', answerDir === 'auto', String(answerDir));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
